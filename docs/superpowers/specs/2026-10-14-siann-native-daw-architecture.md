# SIANN Native DAW Architecture

Date: 2026-10-14

Status: Accepted, revision 3.1 (realtime data flow resolved for M2, after review). Revision 2.1 was
accepted by [ADR-0016](../../adr/0016-build-native-cpp-daw-engine.md) on
2026-10-21; revision 3 was accepted on the same day to unblock M2.

Reviews of revision 1 (kept outside the repo):
`D:\research\siann-arch-review\review-codex.md`,
`review-claude-pane.md`, `review-fable-subagent.md`.
Reviews of revision 2: `rev2-review-claude-pane.md`, `rev2-review-codex.md` in the
same directory.

## Purpose

This document records the architecture for SIANN as a long-term, production-level
DAW that is natively operable by AI agents: an "open AI DAW" built from scratch in
C++, with a web-technology UI, a desktop shell, and a protocol that humans and agents
share equally.

It replaces the Ardour-derived engine direction (ADR-0003, ADR-0014). ADR-0015
(DAWproject export from the Node bridge) remains the shippable product and the
interchange path until the native app reaches M5. ADR-0016 supersedes ADR-0003 and
ADR-0014; see "Documents made stale by this decision".

Revision 2 incorporates three independent reviews. The main changes: the realtime
data flow is now specified (document vs prepared graph vs audio state, structural vs
parameter channels, retire queue), a latency model and automation precision contract
were added, the history model was unified into a revision DAG, recording and crash
recovery moved into the core design, the JUCE boundary was made honest (main thread,
GUI dependency, a separate JUCE-free host for embedded), MIDI, channel layouts, the
time model and the session format were specified, and milestones were reordered with
kill criteria.

Revision 2.1 records the decisions needed to start M0 and to freeze the M1
contracts: repository layout, WebSocket library, a framework-free `siann-host-api`
module, the hash and number encoding contracts, the revision envelope, write-ahead
log ordering, the time rounding rule, the job-then-command rule, and the M1 scope.
It also moves device-side realtime sample-rate conversion into M2, so sessions play
on devices that cannot run at the session rate (Windows WASAPI shared mode).

Revision 3 resolves the realtime gaps found in the review of revision 2: graph
ownership through a graph driver state machine, a thread table with an acyclic
wait graph, a control dispatcher as the single parameter producer, a complete
queue table, duck-and-swap graph transitions with one transition in flight,
generation-tagged locate, the recording offset per monitoring mode, and audition
without cached runtime graphs. Revision 3.1 applies an independent review of
revision 3: two ring slots per track for locate, pinned instance lifetimes,
epoch handling across a pending swap, non-blocking cross-thread messages with
device control on the main thread, a transition watchdog, parameter handling
during offline render, a write-pass end marker, and a calibrated recording
offset.
Realtime topics found in the review of revision 2 (graph ownership without a
callback, command-thread duties, queue completeness, locate, instance lifetime) are
deferred to revision 3, which must be accepted before M2 starts. See "Deferred to
revision 3".

## Decision summary

| Topic | Decision |
|---|---|
| Product | A production-level DAW (multitrack audio and MIDI, automation, plugins, routing, groups, VCAs, recording, bounce) that AI agents operate through reviewed, reversible plans |
| Engine | Written from scratch in standard C++ (C++20), headless, its own process |
| Engine base | No Ardour fork. JUCE only in the desktop host target (audio devices, VST3/AU hosting, plugin editor windows). A JUCE-free host target exists for embedded |
| Core purity | `time`, `model`, `command`, `midi`, the graph and built-in DSP depend on no framework; CI builds the core without JUCE |
| Threading v1 | One realtime audio thread processes the whole graph. Parallel graph processing is added later behind a deadline test |
| UI | Web technology (TypeScript), talking to the engine only through the SIANN protocol |
| Desktop shell | Electron. One Chromium everywhere, one UI test environment |
| macOS engine packaging | The engine ships as a helper app bundle inside the Electron bundle |
| Remote UI | The same web UI in a Chromium-based browser against a running engine |
| Agent access | MCP adapter over the same command layer the UI uses |
| History | One revision DAG is the single source of truth for undo, journal, plans and proposal branches |
| Hashing | RFC 8785 (JCS) canonical JSON, shared by the Node bridge and the C++ engine; document hash is an RFC 6962 Merkle tree over entity hashes (see "Canonical JSON and hashes") |
| Repository | Same repository: native code under `native/`, Electron app under `app/`, shared fixtures under `fixtures/` |
| WebSocket | IXWebSocket, pinned, behind a thin adapter, from M0 |
| Sample rate | Session rate is invariant; device-side realtime SRC in M2 when the device cannot run at the session rate |
| Reference | SoundCraft (`storytold/soundcraft`, MIT/Apache, Rust) for module layering and "every action is a command". Its realtime internals are explicitly not a reference (see "What we do not copy from SoundCraft") |
| Name | SIANN（聲） |

## Why these decisions

### Why C++ from scratch, not an Ardour fork

- Every major DAW core (Cubase, Pro Tools, Logic, Live, Bitwig, REAPER, Ardour) is
  C++. Realtime audio needs deterministic memory and no GC pauses; VST3, AU and CLAP
  SDKs are C/C++.
- The maintainer is fluent in C++ and not in Rust; for a multi-year project, fluency
  matters more than marginal language advantages.
- The Ardour fork path failed on Windows builds, carries GPL obligations, and Ardour
  9.5 ships its own MCP surface upstream that will not adopt SIANN's plan/review
  model. Owning the core makes the command/plan/journal model native.
- C++ keeps embedded Linux reachable.

### Why JUCE only in the desktop host

- Plugin hosting needs code that has met thousands of real plugins;
  `juce_audio_processors` has that history. `juce_audio_devices` covers ASIO,
  WASAPI, CoreAudio, ALSA and JACK.
- JUCE is not a thin library: on macOS its message loop must own the process main
  thread, and `juce_audio_processors` depends on `juce_gui_basics`/`juce_gui_extra`,
  which on Linux pull in X11. So JUCE cannot be "just a boundary" on a headless board.
  The design therefore has two host targets (see `siann-host`), and the core is
  framework-free so both targets share everything above the host.
- Tracktion Engine was considered as the fastest route to production features. It
  was not chosen because SIANN's model, command layer and journal must be the core,
  not an add-on to another model. A Tracktion decision gate is scheduled at the end
  of M2.

### Why a web UI with an Electron shell

- The UI becomes just another client of the command layer. ADR-0006 becomes a
  physical property of the system.
- The same frontend serves the desktop app and remote browser control.
- System-WebView shells (Tauri etc.) were rejected after experience showed WebKit and
  WebView2 diverge often enough to require per-engine UI fixes; a DAW UI (timeline,
  waveforms, automation curves, drag, high-rate meters, Canvas/WebGL) is the kind of
  UI that hits those differences. Electron ships one Chromium.
- Install size is irrelevant in this domain. VS Code and Figma desktop show Electron
  can host demanding professional UIs.

## Goals

1. Production-level DAW capability over time, defined by measurable criteria (see
   "Production-level criteria"), not by an open-ended feature list.
2. Every user-visible action is a typed command, reachable from UI, keyboard, CLI,
   protocol and MCP, with identical undo and journal behavior.
3. Agents propose; humans review and approve. Plans are hashed, approval is explicit,
   application is journaled, and session edits are reversible. External side effects
   (recorded audio, rendered files) are never destroyed by undo or rollback.
4. The core is portable to embedded Linux without the UI and without JUCE.
5. The project stays buildable and evolvable by a very small team for years.

## Non-goals (for now)

- Prompt-to-song generation inside the engine. Generative models plug in through
  provider adapters (ADR-0009).
- Pixel-perfect cloning of any existing DAW.
- Non-Chromium browsers for remote UI.
- Microcontroller targets.
- AAX plugin support.
- Real-time collaboration between multiple humans.

## Production-level criteria

"Production level" means these are met and covered by automated tests or recorded
manual runs:

- 64 tracks at 48 kHz, 128-sample buffer, 30 minutes playback, zero xruns on a
  reference machine per platform. An xrun here is a deadline miss: a device
  callback that took longer than its buffer period (`frames / deviceRate`).
  Disk-stream underruns and device-side SRC underfill are counted and reported
  separately, and must be zero as well (`siann-cli bench` reports all three).
- PDC error of 0 samples across direct, send, aux and sidechain paths (null tests).
- One hour of 16-track recording with a forced engine kill at a random time loses at
  most the last 1 second of audio and no session edits before the last journal fsync.
- Plugin crash during playback: UI survives, engine restarts, session recovers.
- Offline render equals realtime render (null test) for the same session.

Honest schedule: one person full-time reaches "lean production" in roughly 3 to 5
years. Milestones are designed so that something useful exists at every stage.

## System overview

```text
=========================== Clients (send commands, receive events) ===========================

  Electron app              Remote browser            MCP client              siann-cli
  (main: Node.js,           (Chromium only,           (Claude Code,           (headless tests,
   renderer: Web UI)         same Web UI)              Codex, ...)             replay, CI)
        |                        |                        |                        |
        +------------- WebSocket / HTTP (127.0.0.1 + token by default) ------------+
                                          |
=================================== siann-engine process ====================================
                                          |
   siann-protocol     ProtocolServer . McpAdapter . EventStream
                                          |
   siann-command      CommandProcessor . RevisionDag . Plan . Journal(WAL) . Jobs
                                          |
   siann-model        SessionDocument (immutable, structurally shared)
   siann-time         AudioTime / MusicTime . TempoMap . MeterMap . Timecode
   siann-midi         event lists, MIDI 1.0 now, UMP-ready
                                          |
   siann-graph        GraphCompiler . PreparedGraph . LatencyModel . StateMigration
   siann-engine       Engine . AudioThread . ParamChannel . Outbox . Butler . Transport
   siann-dsp          built-in processors, meters, loudness
                                          |
   siann-host-api     PluginHost . AudioDevice . MidiDevice . MediaReader
                      (pure interfaces, buffer views, event lists)
                                          |
   siann-host-desktop (JUCE)       |   siann-host-headless (no JUCE)
   AudioDevice, MidiDevice,        |   ALSA/JACK device, ALSA MIDI,
   VST3/AU host, editors           |   LV2 via lilv
   ClapPluginHost (shared by both targets)
                                          |
   siann-io           session bundle, media pool, blob store, DAWproject import/export
```

## Process model

```text
+--------------------- SIANN.app / SIANN.exe (Electron package) ---------------------+
|                                                                                    |
|  Electron main process (Node.js)                                                   |
|   |- BrowserWindow: Web UI (TypeScript); nodeIntegration off, contextIsolation on  |
|   |- spawns and supervises the engine; crash-loop backoff                          |
|   `- hands port + token to the renderer via preload                               |
|                                                                                    |
|  Engine (C++ process)                                                              |
|    macOS: SIANN.app/Contents/Helpers/SIANN Engine.app (LSUIElement=1)             |
|    Windows/Linux: siann-engine executable                                          |
|                                                                                    |
|   main thread       desktop: JUCE message loop (Cocoa/Win32 events, plugin         |
|                     instantiation, state get/set, plugin editor windows)           |
|                     headless: plain event loop                                     |
|   audio thread      realtime; v1 processes the whole graph alone                   |
|   command thread    the only session mutator; validates, applies, journals         |
|   compiler worker   builds PreparedGraph from immutable inputs                     |
|   control dispatcher gestures, parameter dispatch, meters to clients               |
|   butler thread(s)  disk read-ahead, seek prep, record write-through               |
|   protocol thread   WebSocket/HTTP/MCP I/O                                         |
+------------------------------------------------------------------------------------+
```

- The engine is the trust boundary. Only the command thread mutates the session.
- On desktop, the engine `main()` initializes JUCE, starts background threads, then
  enters the JUCE message loop on the main thread. JUCE-specific code stays in
  `siann-host-desktop`; the core never sees it.
- macOS: the engine is a helper app bundle with its own Info.plist and signature,
  hardened runtime and `com.apple.security.cs.disable-library-validation` (required
  to load third-party plugins). It temporarily switches activation policy to
  regular when opening a plugin editor. AU (especially AUv3) requires the host to be
  a bundle, which this satisfies.
  The microphone usage text (m5c-ui-status-first-run) is
  `mac.extendInfo.NSMicrophoneUsageDescription` in `app/electron-builder.json`,
  in English, so the Electron bundle carries it once a macOS package is made; a
  Node test reads it. The engine helper bundle's Info.plist and the
  `com.apple.security.device.audio-input` entitlement belong to m0-macos-bundle,
  which is not built. From source the Electron binary's own Info.plist carries a
  usage text, which is what the `macos-microphone` gate runs against.
- Windows: plugin editor windows are owned by the Electron window via
  `GWLP_HWNDPARENT` across processes for z-order. macOS cannot parent windows across
  processes; editors float and the engine activates itself. Float is what stands in
  for ownership there: the window sits at `NSFloatingWindowLevel`, so clicking the
  Electron window does not bury it, at the price of it staying above other
  applications too. The `macos-hands-on` gate judges whether that is acceptable.
  If it is not, the next step is conditional floating: the engine observes
  `NSWorkspaceDidActivateApplicationNotification` and keeps editors at
  `NSFloatingWindowLevel` only while Electron or the engine is the active
  application, at `NSNormalWindowLevel` otherwise, so an editor never covers a
  third application. The kill criterion in M0 applies only after both have been
  judged. The editor window also carries
  `NSWindowCollectionBehaviorFullScreenAuxiliary`, so it may join another
  application's fullscreen space instead of hiding behind a fullscreen Electron.
  The engine never calls `[NSApp finishLaunching]` (JUCE's message loop runs
  without it); the hands-on check watches for what that costs.
- The `siann-engine` executable (`native/apps/engine`, m0-electron-shell) is built
  by the core-only configuration too (CI builds it without JUCE). It links
  `siann::session`, `siann::protocol`, `siann::playback` and `siann::host_fake`; a
  `SIANN_WITH_JUCE` build also links `siann::host_desktop` and serves from
  `MainThreadLoop` on the main thread, where the core-only build sleeps between
  ticks. It is started as
  `siann-engine --session <bundle> [--host 127.0.0.1] [--port 0] [--mcp-trusted]
  [--lan --lan-state <dir> [--lan-host <addr>] [--lan-port 0] [--ui-dir <dir>] [--lan-forget-clients]]
  [--owner-window <handle>] [--device <id>]
  [--device-backoff <initialMs>:<maxMs>:<resetAfterMs>] [--midi-device <fake|system>]
  [--fake-callback-nanos N] [--fake-open-failures N] [--fake-outputs N] [--plugin-dir <dir>]... [--plugin-registry <file>] [--test-wedge]
  [--record-ring-frames N] [--test-writer-stall-millis M] [--test-hold-commit <file>]
  [--test-midi-script <file>] [--test-device-list <file>]`
  and announces itself with the launcher handshake (siann-protocol, Protocol v0
  item 17). `--lan` and its flags open the LAN listener (m7-lan-mode:
  siann-protocol, M7 amendments (m7-lan-mode)); `--host` names the
  loopback listener. `--plugin-dir` (repeatable) adds a directory to the platform's
  standard plugin directories the registry is filled from; one on a UNC path or
  inside the session bundle is a usage error. `--plugin-registry` names the JSON
  file that keeps the approvals (Protocol v0 item 21); the shell passes
  `<userData>/plugin-registry.json`. Filling the registry at launch lists paths
  only and runs no plugin code, so one bad file cannot fail the launch.
  `--test-wedge` is test-only (m5-shell-hardening): the engine serves
  with no stop flag, so it ignores stdin EOF and SIGTERM the way a wedged engine
  does, and the shell's e2e proves the bounded quit against it. It is a usage error
  unless the engine's environment has `SIANN_SHELL_TEST=1` (inherited from the
  shell under test; the launch test sets it), so a shipped shell cannot pass it.
  `--record-ring-frames` and `--test-writer-stall-millis` (m6b-overflow-continue,
  "Recording") are test-only under the same rule, and so is `--test-hold-commit <file>`
  (m6b-commit-off-thread): the worker that prepares a recording's takes waits until
  that file exists, so a test can act between a recording's end and its revision.
  `--test-midi-script <file>` (m6b-midi-record, test-only under the same rule) gives
  the fake MIDI input of `--midi-device fake` a script: a JSON list of `{nanos, bytes}`,
  each played at `nanos` after the input opens; it implies nothing without
  `--midi-device fake`.
  `--test-device-list <file>` (m5c-ui-status-first-run, test-only under the same
  rule, with `--device fake`) names a JSON array of `{id, name, type,
  inputChannels, outputChannels, isDefault, isDefaultInput, separateInputOutput}`
  that `engine.devices` lists in place of the build's own list (an empty array is
  a computer with no device); every listed id opens the fake device. The main
  thread's tick reads the file again when its size or write time changed and
  reports that as a device list notification, so one coalesced
  `engine.devices_changed` follows (Protocol v0 item 39) and
  `features.deviceListEvents` is true under the option.
- The engine runs the graph driver on a device (m4-engine-device). M4 interim note:
  the process's main thread is both the command thread and the control thread. The
  protocol server runs without a pump thread, and the main thread calls one tick at
  most every 10 ms between passes of its message loop: the server's pump (requests
  and events), the playback engine's tick (transport, dispatcher, driver poll,
  compiles), then the meter publisher. That keeps `GraphDriver`'s one non-realtime
  control thread, keeps device open, start and stop on the main thread ("Threads and
  waiting rules"), and is how `siann-cli` already drives the engine. A slow command
  delays a tick, never the audio thread; separate command and dispatcher threads
  arrive when the graph compiler moves off this thread. The graph compile runs on
  this thread too (m4-plugin-node, decided 2026-11-08): a plugin's instantiation is
  a synchronous call with no timeout, and the compiler -> main edge with a timeout
  in "Threads and waiting rules" describes the compiler thread to come; a slow
  plugin delays a tick, never audio.
- Device policy: `--device <id>` means what it means for `siann-cli play`. `fake` is
  the paced `FakeAudioDevice` with loopback and one buffer of input and output
  latency, on every build. `<type>/<name>` is a JUCE device of a `SIANN_WITH_JUCE`
  build; without the option that build opens the default output device of the first
  type, and a core-only build has no device. `--fake-callback-nanos N` times the
  driver's callbacks with a clock that advances N ns per reading, as in `siann-cli`
  (a usage error without `--device fake`), and `--fake-open-failures N` makes the fake
  device refuse its first N opens with `device_open_failed`, as a device another
  application holds does, counted in all across a selection's new handles (the same
  usage error). `--fake-outputs N` (m5c-engine-io; 1 to 32, 2 without it, the same
  usage error without `--device fake`) gives the fake device N outputs, named
  `Fake Out 1` to `Fake Out N`, on every handle a selection makes; its two inputs
  loop the first two back. A device failure at launch
  (`no_device`, `device_open_failed`, a core-only build's `no_audio_backend`) never
  fails the launch: the engine writes one diagnostic line to stderr and serves;
  `engine.status` shows `device: null` with `deviceError {code, message}`, and
  `transport.play`, `transport.stop` and `transport.locate` answer `no_device`. A
  session whose media cannot be loaded is served the same way, with the code in
  `deviceError`, the host builds the graph again at every new head while the first
  graph could not be built, and plays once a commit no longer needs the missing file
  (m5-engine-sessions-devices: no relaunch). Meanwhile commands still run:
  `proposal.merge` and `proposal.discard` reach the session directly (nothing is
  heard, so no sound has to follow), and only `audition.hear` and
  `audition.preview` answer `audition_unavailable`. That
  is any failure to build the first graph: the engine's `media_missing`,
  `media_hash_mismatch` and `media_mismatch`, the readers' `unsupported_media`,
  `decode_failed` and `too_large`, and `load_failed` for anything else (an I/O error,
  say). One bad file must not end the process: the shell would restart it until it
  gave up, and the session could not be opened at all. A commit that needs such a file
  keeps the graph that plays, with one diagnostic line. A device that stops while the
  engine runs (`device_lost`) is served the same way too.
- Reopening the device: the shell restarts only an engine that exits, and an engine
  without a device serves on, so the engine does the retrying, under the shell's
  backoff. The shell passes its own constants with `--device-backoff` (without it the
  engine uses the same defaults: 250 ms, 10 s, 30 s). After a failed open or a
  `device_lost` the main thread opens the device again from its tick, the delay
  doubling from `initialMs` to `maxMs`; the count resets once a device has run for
  `resetAfterMs`. A relaunch after a crash that finds the device still held is this
  same path. Unlike the shell's restarts the retries never give up, because the engine
  is serving and a device can come back at any time; `no_audio_backend` is not
  retried, and a session that did not load is built again at its next head, not on
  a timer. `engine.select_device {id}` (Protocol v0 item 22) closes the running
  device and opens the named one through this same path, its retry count from zero.
  A selection with its own rate or buffer size that is refused goes back to the
  selection that ran before, and a restart the driver's control panel asks for
  reopens the same selection at the driver's size and rate (Protocol v0 item 44).
  Each new reason goes to stderr once, and
  `engine.status` shows the latest in `deviceError`. A reopened device starts stopped
  at the playhead, its counters from zero. An open runs on the main thread, so a slow
  one delays a tick, never audio.
- `--owner-window` carries the Electron window's native handle (decimal; the
  HWND on Windows). The shell creates its window first, so it has the handle to
  pass, and reads it again for every restart; only Windows uses it, and the core-only
  build accepts and ignores it. `--open-editor` was M0's only way to reach an
  editor, which the `macos-hands-on` gate and `m0-exit-signed` ran through: the
  engine probed the bundle, instantiated it and opened its editor, owned by that
  window, before the ready line. M4 (m4-plugin-node) removes the flag and the
  shell's `SIANN_OPEN_EDITOR`: `plugin.open_editor {slotId}` and
  `plugin.close_editor {slotId}` (Protocol v0 item 19) open and close the editor
  of a plugin in the graph on the engine's main thread, owned by `--owner-window`
  on Windows, and the two gates open an editor through the method. A core-only
  build answers `no_plugin_host`. Decided by Fable, delegated by the maintainer, 2026-11-08.
- Session at launch: `--session <bundle>` is required. When the directory does not
  exist the engine creates a new empty session there (`Session::create` with
  `Document::create(<bundle stem>, 48000, 120000)`), otherwise it calls
  `Session::open`. Since m5b-ui-project the shell chooses the bundle in this
  order: with `SIANN_SESSION_DIR` set (tests), `<dir>/Untitled.siann` and no
  start view; else the bundle opened last, when its `session.json` exists;
  else, when no record exists yet but the M0 default
  `<userData>/sessions/Untitled.siann` does, that bundle, adopted as the last
  one; else a scratch bundle `<userData>/start.siann`, never listed as recent,
  with the renderer's start view (the new project form and the recent
  list, m5c-ui-start-projects) over the window; when the last bundle is gone
  the start view lists it as missing. The record is
  `<userData>/recent-projects.json` (`{"schema": "siann.recent.v2", "recent":
  [{"path": <absolute bundle path>, "openedAt": <ISO 8601 UTC or null>}],
  "folder": <absolute folder of the last New, or absent>}`): at most ten
  entries, newest first, deduplicated, the first being the last opened, each
  with the time it was last opened. A `siann.recent.v1` file (a list of paths)
  is read with every `openedAt` null and rewritten as v2 at the next write; a
  malformed file or a relative entry is ignored. An entry whose `session.json`
  is gone is kept and reported `missing: true` each time the shell is asked for
  its state; only the user's Remove from list (or the ten-entry limit) takes an
  entry out, and that writes the record file and nothing else: no bundle is
  ever deleted, moved or overwritten by the record. It lives in user data,
  never in the session. The protocol never tells a client the bundle's path
  (`session.opened` and `session.open`'s result carry none), so the renderer
  reports each successful `session.create` and `session.open` through the
  preload bridge (`window.siann.project`: `state`, `chooseFolder`,
  `newTarget`, `chooseOpen`, `opened`, `forget`, `show`, `scratch`, `closed`,
  `onChange`); the shell keeps it as the current bundle, which the next engine
  restart is launched on, writes the record and rebuilds the menu. `state()`
  answers `{current, startView, folder, recent: [{path, name, folder,
  openedAt, missing}]}`. `chooseFolder()` is the shell's
  `dialog.showOpenDialog` (`openDirectory`, `createDirectory`), opened at the
  folder it answered last in this run, else at `folder`, and answers a
  folder or null. The shell takes no path on the window's word: a share or a
  Windows device path (`\\server\share`, `//server`, `\\?\`, `\\.\`) is
  refused before any file system call, in the record, in a dialog's answer
  and in every call below; `newTarget` answers null for a folder that is
  neither `folder` nor one `chooseFolder` answered in this run; and `opened`
  is ignored unless the shell issued the path (a `newTarget` path, a
  `chooseOpen` answer, an entry of the record), the folder of the next New
  being kept from a created `newTarget` path only. `newTarget({folder, name, numbered?})` answers `{folder,
  path, exists, free, reason}`: the shell makes `<folder>/<name>.siann`, as it
  makes export paths, `free` is the first of `name`, `name 2`, `name 3`...
  whose bundle does not exist (with `numbered`, the form's default name, the
  first of `name 1`, `name 2`...; a folder that is not absolute or a name that
  is not a string answers null), and `reason` is null or why the name cannot be a folder name
  (empty, over 64 characters, a control character or one of
  `< > : " / \ | ? *`, a trailing dot or space, a Windows device name).
  `forget(path)` removes one entry; `show(path)` shows a path of the record in
  the file manager, only when it exists; `scratch()` answers `{path, exists}`
  for the scratch bundle and `closed()` makes it current again (Close
  Project). The default folder of the form is the kept `folder` when it is
  still a directory, else `app.getPath('documents')`; `SIANN_PROJECTS_DIR`
  takes the place of Documents for tests (read only under `SIANN_SHELL_TEST`,
  and a kept folder still wins over it), so no test writes to the real
  Documents folder. The
  open dialog is the shell's (`dialog.showOpenDialog` on a directory); the
  save dialog of m5b-ui-project is gone. The application menu
  is Electron's native menu, built by the shell from a model the renderer
  sends (`window.siann.menu`: `set`, `onCommand`; command id, catalog label and
  chord); its accelerators are shown but not registered
  (`registerAccelerator: false`, and a click marked `triggeredByAccelerator`
  is ignored on macOS), so the renderer's key dispatcher stays the one key
  layer, and a click sends the command id back to the renderer. Every IPC
  handler checks that the sender is `siann://app` and that a path is an
  absolute string.
- The kept audio device (m5c-ui-device-choice): the shell launches the engine
  without a device argument and keeps the user's last successful choice in
  `<userData>/audio-device.json` (`{"schema": "siann.audio-device.v1",
  "output": <device id>, "input": <device id> | null}`), written to a temporary
  file and renamed over the old one; a malformed file, another schema or a
  wrong type reads as no choice. It belongs to this computer: no device id is
  ever written to a session or sent in a `command.execute`. The renderer reads
  and writes it through the preload bridge (`window.siann.audio`: `choice`,
  `keep`, and since m5c-ui-status-first-run `microphone`, `askMicrophone`,
  `openMicrophoneSettings`) and does the selecting ("Frontend").
  Since m5c-ui-setup-complete the record also remembers a rate and a buffer
  size per device: an optional `settings` object keyed by output device id,
  each entry `{sampleRate?, bufferFrames?}` (positive integers). A file
  without it reads as before; a malformed entry is ignored without losing the
  choice; at most 32 entries are kept, the oldest dropped first. The bridge
  gains `keepSettings(id, values | null)` (null forgets the device's values)
  and `openAudioMidiSetup()` (macOS only: the shell opens Audio MIDI Setup),
  and `choice()` returns `{output, input, settings}`, `output` and `input`
  null when the file holds settings but no choice.
  Since m5c-ui-io-names the record also keeps the names of the device's
  channels: an optional `io` object keyed by device id (inputs under the open
  input's id, outputs under the output's id; an ASIO device holds both), each
  entry `{inputs?: {names: {<0-based channel>: string}, pairs: [<even first
  channel>]}, outputs?: {names, pairs, main?: <even first channel>}}`. `pairs`
  lists the linked pairs; without it a side has its default (outputs linked,
  inputs not). A name is trimmed, at most 64 characters, without control
  characters, and an empty name removes the entry. At most 32 devices are
  kept, the oldest dropped. A malformed entry is ignored without losing the
  choice or the settings, and every write keeps the rest of the record. The
  bridge gains `keepIo(id, entry | null)` (IPC `siann:audio:keep-io`), and
  `choice()` returns `io` with the rest. A plain browser tab has no shell, so
  names last for the page only. Names never reach a session, a command or the
  agent: the document stores channel numbers.
- Crash-loop backoff: the shell restarts the engine after a delay that doubles from
  250 ms to a 10 s cap; the counter resets once the engine has stayed up 30 s;
  the shell allows 5 consecutive restarts (`SIANN_SHELL_MAX_RESTARTS`), so the exit
  after the fifth restart, the sixth exit in a row, ends the restarting and shows
  the exit code and the last stderr lines. The delays are shell constants that
  `SIANN_SHELL_BACKOFF_MS` and `SIANN_SHELL_MAX_RESTARTS` override, so tests run
  fast. A restart yields a new port and token (item 7: per-launch); the renderer
  receives the new pair through the preload API (`window.siann.engine.current()`
  and `onChange`) and reconnects. Since m5-read-model the renderer holds the
  read model ("Frontend") and resyncs on reconnect as in item 11: with
  `session.sync` when the auth reply's `seq` is newer than its `lastSeq` or the
  `sessionId` changed (an engine restart), as `protocol-events-v1.md`, "Client
  read model", describes.
- The restart state (m5c-ui-feedback-window; UI redesign 11.1). The supervisor emits
  `state`: `restarting {inMs, attempt}` when an exit schedules the next launch,
  `launching` when it spawns one, `running` at the ready line and `gave-up` with the
  exit code and the last stderr lines; `retryNow()` cancels a scheduled restart and
  launches at once, and after a give-up resets the restart count and launches again.
  The shell sends each state to the window (IPC `siann:engine:state-changed`, and the
  invoke `siann:engine:state` for the current one) and runs `retryNow()` on
  `siann:engine:retry`; both check that the sender is the window's own page, as every
  project handler does. The preload bridge passes them as `window.siann.engine.state()`,
  `onState` and `retry()`, checking each state's shape again.
  The give-up has no native message box any more: the window's banner says it.
- The close question (m5c-ui-feedback-window). While the renderer says it records
  (`siann:power:recording`, the power-save signal), the window's close is held: the shell
  sends `siann:window:close-asked`, and closes when the window answers
  `siann:window:close-answer` with true (Stop and close, after the take has ended),
  keeps the window on false (Keep recording), and closes anyway when no answer comes
  within 5 s, so a wedged renderer never keeps the window open. The window sends
  `siann:window:close-shown` as it shows the question: it is alive, so the bound is
  lifted and the user answers in their own time. Quitting from the application menu
  goes through the same close. The preload bridge's `window.siann.window` carries
  them: `onCloseAsked`, `closeShown()` and `answerClose(close)`.
- About's Copy diagnostics (m5c-ui-feedback-window; UI redesign 11.1). The renderer's
  permission handlers refuse the clipboard, so the window hands the text its About panel
  shows to the shell (`window.siann.copyDiagnostics(text)`, the invoke
  `siann:diagnostics:copy`, the sender checked), which writes it and answers true or
  false, as `copyAgentConnection()` does for the MCP connection settings. A text that is
  not a string, is empty or is longer than 64 KiB is refused. Before it writes, the shell
  replaces every occurrence of the running engine's token and MCP key with `[redacted]`,
  so neither can reach the clipboard this way whatever the text held.
- Ending the engine: the engine catches SIGTERM and only sets a flag its main
  thread polls, so neither stdin EOF nor SIGTERM ends a wedged engine. On quit the
  shell closes the engine's stdin and sends SIGKILL after 5 s. A launch that writes
  no ready line within 30 s (`SIANN_SHELL_READY_MS` overrides it) is a failed
  launch, as a bad ready line is. A failed launch ends the engine's stdin, then gets
  SIGTERM, then SIGKILL after 2 s, and restarts under the backoff. In both cases, if
  no exit follows 2 s after SIGKILL the shell counts the engine as gone and carries
  on, so quitting and restarting are always bounded. A `kill()` that returns false
  or throws (either signal) is logged to the launch's stderr lines (shown when the
  shell gives up); the child still counts as gone only on its exit event or once the
  2 s after SIGKILL have run out, never at the failed kill itself.
  `SIANN_SHELL_STOP_GRACE_MS` and `SIANN_SHELL_KILL_GRACE_MS` override the 5 s and
  2 s graces (tests set them short). The worst case for a quit is about 11 s: a
  launch that fails just before the 2 s after SIGKILL run out starts the
  failed-launch sequence again, so 5 s, then 2 s, then 2 s, then 2 s. On Windows
  both signals are `TerminateProcess`.
- Single instance (m5-shell-hardening): the shell calls
  `app.requestSingleInstanceLock()` before `whenReady`; a second launch that does
  not get the lock quits at once, before it starts an engine, and the holder
  restores and focuses its window on `second-instance`. Two shells on one machine
  would run two engines on one session bundle.
- Permissions: `session.defaultSession`'s permission request, permission check and
  device permission handlers deny everything for every origin. The renderer needs no
  microphone, camera, notifications or devices: audio I/O is the engine's.
  The renderer's CSP `connect-src` is `ws://` and `http://` to `127.0.0.1` only
  (the engine's socket and its peaks route, Protocol v0 item 23). That is the
  Electron copy. The copy the engine serves to a browser in LAN mode gets its
  policy from the engine as a header, with `connect-src` narrowed to the engine's
  own https origin (siann-protocol, M7 amendments (m7-lan-mode), 6).
  The microphone (m5c-ui-status-first-run): the shell, not the renderer, reads
  and asks macOS through `systemPreferences` (`window.siann.audio.microphone()`
  answers `granted`, `denied`, `restricted`, `not-determined`, or `granted` off
  macOS; `askMicrophone()` asks once and answers the same;
  `openMicrophoneSettings()` opens
  `x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone`).
  The renderer's own permission handlers still deny everything. On macOS the
  renderer asks before it opens an input (the first record enable or monitor,
  and a choice of input in Studio Setup); a refusal opens no input and is said
  in a toast and in Studio Setup's banner with an Open System Settings button.
- No devtools or reload: the shell installs an application menu built from role
  items without `toggleDevTools`, `reload` and `forceReload` (quit and the edit
  roles stay, and the app menu on macOS), the window has `webPreferences.devTools`
  false, and `before-input-event` swallows F12, Ctrl/Cmd+Shift+I, plain Ctrl/Cmd+R and
  F5 (Ctrl/Cmd+Shift+R goes on to the renderer as Record's laptop fallback and,
  with no reload role, reloads nothing). This does not depend on `app.isPackaged`, so the e2e proves the packaged build's
  behaviour; `SIANN_SHELL_DEVTOOLS=1` re-enables devtools and the keys for
  debugging. `setWindowOpenHandler` denies every `window.open`: no second window
  opens. One address is handed to the user's browser on the way (`shell.openExternal`):
  the source link's, which is the running engine's `about.source.url` (the ready
  line's `about`) or a path under it, over https and without credentials
  (`app/src/main/source-link.ts`). Any other address, another https one included,
  is handed to nothing. `will-navigate` blocks any URL outside `siann://app/`.
- Crash: Electron restarts the engine with backoff; the engine recovers from the
  last checkpoint plus journal replay; the UI reconnects and resyncs. Exclusive-mode
  and ASIO devices may need a retry delay before reopening. The engine raises no
  dialog when it crashes: on Windows `main()` sets
  `SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX)` and
  `_set_abort_behavior(0, _WRITE_ABORT_MSG | _CALL_REPORTFAULT)` before any plugin
  loads, so a plugin crash ends the process at once instead of waiting on a WER or
  CRT dialog until the shell's kill path (m4-crash-recovery). The abort flags live
  in each CRT: a plugin linked against the shared CRT aborts through the Universal
  CRT (`ucrtbase.dll`), whose flags are the engine's own only when the engine links
  the shared CRT too. The installer's engine links it statically (the
  `desktop-release` preset, "Build, test and CI"), so `main()` there also clears
  `_WRITE_ABORT_MSG` and `_CALL_REPORTFAULT` in `ucrtbase.dll` (and `ucrtbased.dll`
  where present), through `GetProcAddress`, before any plugin loads; the engine still
  imports no Visual C++ runtime. A plugin that links its own static CRT keeps flags no
  host reaches, in either configuration: its `abort()` may show the CRT's box or fast
  fail, and only the error mode (which is per process) still applies to it. The
  package step and the package job run the crash tests against the `desktop-release`
  build. A crash before a live
  parameter change is captured leaves the last durable revision, so the relaunched
  engine never re-runs the change that crashed the plugin ("Gestures", Protocol v0
  item 20). Decided by Fable, delegated by the maintainer, 2026-11-08.
- Plugin sandboxing (one or more plugin worker processes) is a later milestone. The
  `PluginHost` interface is shaped for it from day one (see `siann-host`).

## Realtime data flow

This section is normative. It is the part of the design most expensive to change
later.

### Three layers of state

| Layer | Owner | Mutability | Contents |
|---|---|---|---|
| `SessionDocument` | command thread | immutable values, structurally shared | tracks, clips, routing, automation, plugin slots (by ID + state blob reference), tempo, markers |
| `PreparedGraph` | built on command thread, then handed to the audio thread | immutable topology; owns preallocated buffers | nodes, schedule order, delay lines sized for PDC, references to plugin instances, flattened clip lists and automation segments |
| Audio state | audio thread only | mutable | plugin instances' runtime state, delay line contents, smoothers, meters, playhead |

The audio thread never reads `SessionDocument`. Everything it needs is flattened
into the `PreparedGraph` (clip lists sorted by time, automation as preevaluated
segments, tempo map as a lookup table).

### Two channels into the audio thread

1. **Structural channel**: adding/removing tracks, plugins, sends, routing changes,
   latency changes, and clip or media edits (anything that changes a track's
   flattened clip list). A compiler worker builds a new `PreparedGraph`, and the command
   thread publishes it through the graph driver (see "Graph ownership"). At most one
   structural transition is in flight. Throughput: occasional.
2. **Parameter channel**: gain, pan, mute, send level, plugin parameters, transport.
   A bounded SPSC queue of `ParamChange{slot, paramId, value, rampFrames, epoch}`
   applied at the start of the next block (or at a sample offset for sample-accurate
   targets). `slot` is the node's index in the compiled graph with that `epoch`. The
   audio thread drops changes with an older epoch, applies changes with the current
   epoch, and stops draining at the first change with a newer epoch, which stays at
   the head of the queue until that graph is swapped in. Transport changes carry no
   epoch and travel on their own SPSC lane of the parameter channel, `transportInbox`,
   so a graph swap in flight never holds them back. No snapshot, no recompile. Throughput: up to hundreds per second.

The **control dispatcher** thread is the only producer of `paramInbox`. Gestures from
the protocol thread, plugin editor edits from the main thread and committed values
from the command thread all reach it through `controlInbox`. It keeps, for each
published graph, the map from entity ID to slot, and the overlay of values held by
open gestures; after every graph publication it re-sends the overlay with the new
epoch, so a fader drag continues across a recompile. When `paramInbox` is full it
keeps only the latest value per (slot, param) and retries on its next tick.
M5 (m5-mixer): protocol gestures do not come from the protocol thread yet.
`gesture.update` runs on the command thread like every protocol method, so the
command thread is the producer that puts a gesture's values on `controlInbox`
(`PlaybackEngine::updateGesture`); a direct path from the protocol thread is a
follow-up ("Gestures", M5 amendments).

Continuous gestures (fader drags, knob turns, Touch/Latch automation) use the
parameter channel for every intermediate value. The command layer records only the
gesture boundaries (see "Gestures").

Automation lanes (m6a-lanes) take the structural channel: their segments live in
the `PreparedGraph`, so a lane revision (add, remove, points, read) recompiles and
publishes, and ducks the output over `fadeFrames` like a clip edit (the M2 interim
rule); the disk streams are reused through their stream keys. From
m6a-write-passes a revision whose diff holds only `automation_lane` entries
publishes without a duck: the topology, the streams and the instances are the
ones of the live graph and only lane tables differ, so a pass committed while
playing is not heard as a dip ("Automation", Write modes, item 9). On the
parameter channel, a value for a parameter a lane reads is kept by the node and
not heard ("Automation", Lanes and evaluation), except while a write pass is
open on that parameter (Write modes, item 5).

### Threads and waiting rules

| Thread | Does | May block on |
|---|---|---|
| audio | processes the live graph; pushes outboxes | nothing of SIANN's; inside a hosted plugin's `processBlock`, JUCE's wrapper locks, held by the main thread (the exception under "Realtime rules and enforcement") |
| main | JUCE message loop; plugin instantiate, destroy, state, editors; audio and MIDI device open, start and stop | the audio callback exiting, inside `AudioDevice::stop()`; the block in flight, inside `PluginControl::setState` (`ProcessingPause`, at most one block); the same, inside `ClapPluginHost::runMainThreadCallbacks`, for a CLAP plugin's restart (deactivate and activate) and for a params flush when no block is coming (the driver has said so with `PluginInstance::setBlocksComing(false)`, or, told nothing, none has come for 50 ms or four block periods, whichever is longer); the next block, inside a CLAP `getState` with a value still on its way (no pause) |
| command | validates, applies and journals commands; publishes documents; asks for compiles; installs graphs through the driver | journal and checkpoint I/O |
| compiler | builds `PreparedGraph` from an immutable document and pinned instances | the main thread, for instantiation, with a timeout |
| control dispatcher | gestures, overlays, `paramInbox`, meters to the protocol | nothing outside its own inbox |
| butler | disk read-ahead, seek preparation, record write-through | disk I/O |
| take worker | repairs, hashes and writes the peaks of an ended recording's takes ("Recording") | disk I/O |
| protocol | WebSocket/HTTP/MCP I/O | network I/O; the command thread's answer to an MCP HTTP request (bounded by `ServerOptions::mcpRequestTimeout`, see Protocol v0 item 15) |
| offline render (the jobs worker) | runs `render.start` on its own graph and instances; for `render.bounce` drives the live graph while the driver is `offline` | disk I/O; the butler's fill of the block it is about to render |
| MIDI driver | the platform's MIDI input callbacks | nothing (platform owned) |

- Every message between threads is pushed without blocking. A full queue means the
  sender coalesces (latest value per key) or receives a `queue_full` error for that
  request; nobody waits for space.
- Requests between non-realtime threads are messages with completion messages,
  never synchronous calls. Device control runs on the main thread (JUCE and ASIO
  expect that); the command thread asks for it and continues on the completion.
- The blocking edges are compiler → main (instantiation), main → audio
  callback (inside `stop()`), main → audio callback (one block, inside `setState`,
  and inside a CLAP plugin's restart or idle params flush), main → audio callback
  (the next block, inside a CLAP `getState` with a value still on its way; no pause),
  protocol → command (an MCP HTTP request waits for
  its answer, with a timeout; a full inbox is `queue_full` at once) and, with a
  hosted plugin in the graph, audio callback → main: inside `processBlock` the
  audio thread takes JUCE's `processMutex`, which the main thread holds across a
  plugin-initiated restart, and a parameter's `listenerLock`, which the main thread
  holds while running the listeners of a parameter it edits. The command thread
  never waits on the protocol thread. The audio ↔ main pair is the one two-way edge.
  The argument that no cycle closes: the main thread waits for the audio thread
  only in `AudioDevice::stop()`, `ProcessingPause` and a CLAP `getState`'s wait for
  a block (`ClapPluginHost` takes no lock the audio thread could wait on). It holds `processMutex`
  inside JUCE's `reset`, `prepareToPlay`, `releaseResources`,
  `updateMidiMappings` and `isBusesLayoutSupported`, and SIANN's code can run there: a plugin that changes its
  latency in `prepareToPlay` makes JUCE's client wrapper ask for a `kLatencyChanged`
  restart, which the host runs on the message thread at once (`setLatencySamples`,
  SIANN's `audioProcessorChanged`, `readLatency`, `readTail` and the event sink),
  all under `processMutex` (JUCE's client notes the same call stack for Wavelab);
  and it holds `listenerLock` while a parameter's listeners run, the plugin's own
  and the sink. So the adapter's listener code and the sink run under JUCE's locks,
  under `processMutex` as well as `listenerLock`, and the rule that keeps the graph
  acyclic is that nothing SIANN runs there waits: the adapter reads values into
  atomics and calls the sink; the sink pushes to `pluginEventAny` and does nothing
  else, never `setState` (its `ProcessingPause` would wait for a block that may be
  inside `processBlock` waiting for the lock the sink holds), `setParameter`,
  device control or any other wait for the audio thread. Measured by review: a
  sink that spun 30 ms under `processMutex` on each of four events held the audio
  thread at zero blocks throughout. The table's "at most one block" for
  `ProcessingPause`, and `stop()`'s bound, hold for a plugin whose `processBlock`
  returns; one that waits on the message thread inside `processBlock` hangs the
  main thread in either, with no timeout (worker processes are the remedy). A
  plugin that calls `restartComponent` with a flag that takes `processMutex`
  (`kReloadComponent`, `kIoChanged`, `kMidiCCAssignmentChanged`) from inside its
  own `setActive` deadlocks JUCE's non-recursive `SpinLock` by itself;
  `kLatencyChanged` takes no lock and is fine there. Adding a blocking call
  requires updating this table and showing the graph stays acyclic.
- The compiler reads only immutable inputs: the document, the previous graph's
  descriptor (node identities, slots, latencies) and the instance table. It never
  reads live DSP state.
- M4 interim (m4-plugin-node; decided by Fable, delegated by the maintainer, 2026-11-08):
  `pluginEventAny`'s consumer is the `EngineHost` tick on the main (command)
  thread. `latencyChanged` re-reads the instance's latency, and the `PluginNode`'s
  next block reports it through the graph's latency outbox, which
  `GraphDriver::poll` answers with a recompile; `restartRequested` re-reads tail
  and parameters and polls the JUCE adapter's tail-stale flag; `parameterEdited`
  is counted and dropped until editor edits become gestures (M6a, "Gestures");
  `failed` marks the slot's instance for replacement ("siann-host", Hostile test
  plugin); an overflow sets the instance's resync flag and the tick re-reads
  latency and parameters. The host's instance table calls
  `PluginInstance::setBlocksComing(true)` on every pinned instance when the
  driver's device starts, `false` after it stops, and `true` on an instance
  pinned while it runs (the follow-up "the graph driver says when blocks are
  coming", taken into m4-plugin-node).

### Queues (all bounded, preallocated)

| Queue | Producer → consumer | Kind | Payload | Overflow policy |
|---|---|---|---|---|
| `graphInbox` | command → audio | SPSC, capacity 1 | `PreparedGraph*` + epoch | cannot overflow: one transition in flight |
| `retireOutbox` | audio → command | SPSC, capacity 1 | retired `PreparedGraph*` + epoch | cannot overflow: one transition in flight |
| `paramInbox` | dispatcher → audio | SPSC | `ParamChange` | dispatcher coalesces per (slot, param) and retries |
| `transportInbox` | dispatcher → audio | SPSC | `TransportCommand{generation, position, play}` | bounded; the dispatcher keeps the latest locate pending and retries on its next tick |
| `cycleInbox` | dispatcher → audio | SPSC, capacity 64 | `CycleCommand{enabled, left, right, generation}` | newest wins (the audio thread keeps the last one popped); when full the transport keeps the wrap unarmed and retries on its next tick, and asks the butler for no seek until the push succeeds |
| `clickInbox` | command (`PlaybackEngine::update`) → audio | SPSC, capacity 8 (`kClickTempoTables`) | `const ClickTempo*` | cannot overflow: at most 8 tables are lent to the audio thread (queued, live or awaiting reclaim); a newer table past that waits on the control side, replacing any older one still waiting, and the next `poll()` lends it; never throws, so an update of a committed revision never fails |
| `clickRetire` | audio → command | SPSC, capacity 8 | the replaced `const ClickTempo*` | cannot overflow: bounded by the same 8 lent tables; the control side destroys each on `setClickTempo` and every `poll()` |
| `controlInbox` | protocol (M5: none yet, gestures arrive from command), main, command, butler → dispatcher | MPSC, mutex | gestures, editor edits, committed values, locate, seek-ready | bounded; never waited on: coalesce per key or reply `queue_full` |
| `commandInbox` | protocol, main, compiler, butler, dispatcher → command | MPSC, mutex | requests, completions, gesture commits | bounded; never waited on: reply `queue_full`; gesture commits are coalesced per target |
| `midiInbox[device]` | MIDI driver thread → audio | SPSC per device | timestamped MIDI 1.0 events | capacity 1024; drop and count; the audio thread then sends all-notes-off on the affected channels ("MIDI", MIDI input) |
| `diskRing[track][2]` | butler → audio | two SPSC rings per playing track: the current and the pending slot | audio frames of one seek generation per slot | underrun outputs silence and counts a disk underrun (not an xrun) |
| `butlerRequest` | audio → butler | SPSC | refill hints (track, consumed position); slot releases after a locate | latest-wins per track for hints; releases are never coalesced; the butler also polls |
| `butlerControl` | command → butler | MPSC, mutex | add stream (with start position and the locate generation it was read under), remove stream | bounded; never waited on; completions (stream ready, stream released) are atomics read by the command thread on its tick; if a new stream is not ready within 1 s the graph is published anyway, and the player outputs silence and counts underruns until the butler has taken it |
| `seekRequest` | dispatcher → butler | MPSC, mutex | target position + generation | a newer generation replaces an older one |
| `recordOutbox` | audio → butler | SPSC ring | input blocks of armed tracks | overflow is a reported error, never a block: the take ends at the last frame before the block that did not fit, so a take never has a hole |
| `midiRecordOutbox` | audio → writer | SPSC per MIDI capture slot, 8192 events, preallocated (M6b, m6b-midi-record) | `{stamp, status, data1, data2}`: an input event of an armed instrument track with its stamp | drop and count; the take goes on and reports its overflows |
| `meterOutbox` | audio → dispatcher | SPSC | meter blocks, playhead | latest-value-wins; drop when full |
| `automationOutbox` | audio → command | one SPSC ring owned by the graph driver, preallocated (4096 records) | `(passId, pass, sample, value, dropped)`, then per pass an end marker carrying the pass's last frame | never blocks: when free space falls to the reserve (two slots per open pass, for its final value and its end marker) the newest uncaptured value per pass waits in a fixed pending slot and is counted as thinned ("Automation", Write modes, item 6) |
| `passInbox` | dispatcher → audio | SPSC, 256 | `PassCommand {passId, epoch, slot, param, open, rebind or close}` (Write modes, item 6) | never coalesced; when full the dispatcher retries on its next tick; a command for a newer epoch waits at the head until that graph is live, as on `paramInbox` |
| `laneInbox` | command (`PlaybackEngine::update`) → audio | SPSC, capacity 1 | a lane table: per fader or send node of the live graph whose lanes changed, its new curves (Write modes, item 9) | cannot overflow: one lane swap in flight; a lane-only revision while one is in flight waits for the acknowledgement; while a structural transition is pending or in flight it takes the structural channel |
| `laneRetire` | audio → command | SPSC, capacity 1 | the same table, now holding the replaced curves | cannot overflow: one lane swap in flight; the control side frees the curves, and the acknowledgement is what releases a pass's override (Write modes, item 5) |
| `pluginEventRt` | audio → command | SPSC | events raised inside `process()` (parameter output, latency changed) | coalesced per instance |
| `pluginEventAny` | plugin callbacks on any thread → command | lock-free bounded MPSC | editor edits, restart and latency requests | producer never blocks; on overflow sets the instance's atomic resync flag, and the command thread re-reads its parameters and latency |

### Graph ownership

Whoever calls `PreparedGraph::process()` owns the live graph. The **graph driver**
records who that is:

| Driver state | Owner of the live graph | How a new graph is installed |
|---|---|---|
| `stopped` | command thread | installed directly; the old graph retires at once |
| `realtime` | audio callback | pushed to `graphInbox`, swapped at a block boundary, acknowledged through `retireOutbox` |
| `offline` | the offline render loop | not changed while rendering; edits wait for the render to finish or cancel it |
| `stopping` | nobody until `AudioDevice::stop()` returns | queued until the state is `stopped` |

- `start`: the graph is handed to the audio state before the device starts, so no
  callback can see a half-installed graph.
- `stop` and device loss: the main thread calls `AudioDevice::stop()`, which returns
  only after the callback has exited and will not run again (a host contract). The
  audio state's current-graph pointer is then authoritative: if `graphInbox` still
  holds a pending graph, it is installed directly as live and the old graph retires;
  `retireOutbox` is drained; the state becomes `stopped`.
- Watchdog: a transition that is not acknowledged within 500 ms of audio time (or
  when the device reports itself invalid) moves the driver to `stopping` and asks the
  main thread to stop the device, so a silent device cannot block structural edits.
- Bounce and export stop realtime playback and move the graph to the offline driver,
  then back. M2 does not render offline while playing, so instances are never driven
  by two threads. During an offline render the dispatcher keeps parameter changes in
  its overlay instead of `paramInbox`; the render uses only the document and its
  automation. On return to realtime the overlay is re-sent with the live epoch.
- Bounce (m6c-bounce; decided by Fable, delegated by the maintainer, 2026-12-28):
  1. `render.bounce` on the command thread stops the transport (a running one is
     ducked and stopped: the next callback fades the output to silence over the
     fade length while the transport still rolls, stops the transport where the
     fade ended and stays silent; the command thread waits for that callback, at
     most the watchdog's 500 ms, so only a device that stopped calling back is
     cut), calls `AudioDevice::stop()`, sets the driver to `offline`
     and hands the live graph, its pinned plugin instances (`setBlocksComing` as for
     a callback source) and the butler to the offline-render thread, which is the
     jobs worker; the loop locates to `start`, waits for the butler instead of
     counting an underrun, and applies no fade, click, loudness meter or SRC.
  2. While the driver is `offline`: `command.execute`, plans, undo and redo commit
     to the document as usual and their graph waits until the driver is `stopped`
     again (the bounce renders the graph of `sourceRevision`); gestures stay in the
     dispatcher's overlay (parameter changes wait in `paramInbox`, which nobody
     drains); `transport.play`, `transport.locate`, `transport.record`,
     `audition.hear`, `audition.preview`, `engine.select_device`,
     `engine.open_control_panel` and a second `render.bounce` answer
     `bounce_active`; `render.start` still queues behind it. A control panel asked
     for before the bounce, and a driver's own restart or a reopen after
     `device_lost` that falls due meanwhile, wait for the device to be the engine's
     again (item 3): the command thread never restarts the device while the
     offline-render thread drives the graph's instances.
  3. On the job's end, success or failure, the command thread takes the graph back
     (`stopped`), installs the newest document's graph if one waited, re-sends the
     overlay (the held parameter changes are drained), restarts the device if it
     ran and restores the playhead; the transport stays stopped.
  4. Refused before anything stops: `recording` while a recording runs or a take is
     being committed, `audition_active` while a proposal branch or a plan preview is
     heard (the heard graph would not be main's, and the completion command lands on
     main), `gesture_open` while a parameter gesture holds a moved value or an armed
     lane's write entry (Write armed, a Touch or Latch pass, or its value held until
     its lanes are heard) holds a parameter (the live graph would render a value of
     the dispatcher's overlay, not the document of `sourceRevision` and its
     automation: end or cancel the gesture, disarm the lane), `bounce_unavailable` on
     a server without a live engine (no bounce port), which reports
     `features.bounce: false`.
  5. A head whose graph cannot be built (decided by Fable, delegated by the
     maintainer, 2026-12-28). The bounce renders the graph of `sourceRevision` or
     nothing: once the device has stopped, the command thread compiles the head
     when its commit still waits for its compile, and also when an earlier compile
     of it failed (the host's tick reported it and the older graph plays on; the
     file may be back since). When that compile fails, with an `EngineError` code
     such as `media_missing`, the command thread gives back what it took as item 3
     does (the device runs again if it ran, the playhead is where it was, the
     transport stays stopped; the older graph stays the live one, as after a
     failed compile of the host's tick), `render.bounce` still answers its queued
     job and the job ends `failed` with that code: nothing is rendered and nothing
     commits. It is a job failure and not one of item 4's refusals, because only
     the compile, which runs after the stop, tells whether the head has a graph.
     A later commit is compiled whatever it changed (a fader edit after a failed
     compile is not only a parameter of the older graph).

### Publishing and retiring graphs

- The audio thread holds a raw pointer to the live `PreparedGraph`. Each graph
  carries an epoch.
- A transition is duck-and-swap, not a crossfade between two running graphs: the
  audio thread ramps the outputs of affected paths in the old graph to zero over
  the fade length (default 5 ms), swaps at the next block boundary, and the new
  graph ramps those paths up again. Unaffected paths are untouched (M2 ducks the
  whole output for structural edits; see the M2 interim notes under "Status").
  Exactly one
  graph is processed per block, so a reused plugin instance is never processed
  twice.
- After the swap the audio thread pushes the old graph to `retireOutbox`. Only then
  may the next transition publish; compiling the next graph may already have started.
- Instance lifetime is tracked by pins in the instance table, owned by the command
  thread and keyed by runtime instance identity (not slot ID). The live graph, a
  published graph not yet swapped in, and every compile in progress each pin the
  instances they use (a compile pins its inputs when it starts). On the retire
  acknowledgement the old graph's pins are released, and an instance is sent to the
  main thread for destruction only when its pin count reaches zero. A compile whose
  result is discarded (superseded by a newer revision) releases its pins and
  destroys the instances it created.
- If several revisions arrive during one compile, the next compile uses the latest
  document only.
- No `shared_ptr` whose count can reach zero is ever touched on the audio thread.
  `std::atomic<std::shared_ptr>` is not used (not lock-free on libstdc++ or MSVC).

### State migration

- The compiler reuses every plugin instance, delay line, smoother and meter whose
  entity ID is unchanged, looked up in the instance table and pinned for the
  compile. New plugins are
  instantiated on the main thread at the compiler's request before publication;
  removed ones are destroyed after the retire acknowledgement.
- Disk streams are reused when the track's flattened clip list is unchanged. A new
  or changed track gets a new `DiskStream`, registered with the butler and prefilled
  from the current playhead before the graph is published. If the butler is not
  ready within 1 s, the graph is published anyway (as a late locate proceeds) and
  the stream's underruns are counted and reported until it catches up. The
  registration carries the generation of the last applied locate, read before the
  playhead; when the butler has prepared a newer locate, the stream joins it with
  a second slot prefilled from that locate's target. The graph driver replays the
  last applied locate on every graph it swaps in, so a stream compiled before a
  locate that lands before its graph is published still follows it; streams that
  already follow that generation ignore the replay. The streaming player
  aligns to the timeline by position (slot start plus frames consumed versus the
  block start), so a stream created at compile time plays in time after a later
  swap. On the retire acknowledgement of the last graph that used a stream, the
  command thread asks the butler to remove it; the stream is destroyed only after
  the butler acknowledges the removal. A discarded compile removes the streams it
  created the same way.
- Reverb tails and compressor envelopes survive unrelated edits.
- When a plugin's latency changes, the affected paths recompile; their delay lines
  are rebuilt and the paths are ducked and restored as above.

### Locate

- `transport.locate(target)` goes to the dispatcher, which sends a `seekRequest` with
  a new generation to the butler.
- The butler fills the pending slot of each playing track's `diskRing` from the
  target (default prefill 250 ms), tags it with the generation and publishes the
  ready generation, which the dispatcher reads on its tick (a `controlInbox` message
  once the protocol thread exists in M3). The current slot keeps serving the old
  position, so playback continues untouched.
- The dispatcher then sends the locate through `transportInbox`. At the next block
  boundary the audio thread moves the playhead, swaps each track's current and
  pending slots itself, ducks the master around the jump, and returns the old slot
  to the butler through `butlerRequest`. The butler never touches a slot the audio
  thread is reading, so each ring stays single-producer single-consumer.
- Until ready, playback continues from the old position. A newer locate cancels an
  older one. If the butler is not ready within 1 s, the locate proceeds and any
  underrun is counted and reported.
- Play from stop is a locate to the current position followed by transport start.
  The locate command carries the start, so the playhead moves and starts advancing
  at the same block boundary. The offline
  driver reads media synchronously and needs no handshake.

### Cycle

- While cycle is on and the heard document has locators, the dispatcher arms the
  wrap under a new generation and the butler prefills each stream's pending slot
  from the left locator. When a block reaches the right locator the audio thread
  renders up to it, moves the playhead to the left locator, swaps the slots and
  renders the rest of the block, with no duck and no flush of delay lines or
  plugin state, so the output equals the range laid end to end. The butler then
  prepares the next wrap.
- A slot not ready at the right locator still wraps there; its underruns are
  counted like a late locate. A user locate has a newer generation and cancels a
  prepared wrap. A playhead already at or past the right locator when cycle is
  enabled plays on without wrapping. Cycle with no locators set has no effect. The
  offline driver never cycles.
- The region follows the heard document's locators (handed over with the
  document through `PlaybackEngine::update`), so an undo, a plan and an audition
  change it like any other edit. Toggling cycle compiles nothing and creates no
  revision.
- While a recording captures, the wrap depends on the recording ("Recording", Loop
  recording; M6b, m6b-loop-takes): a loop recording wraps at its own range, fixed when
  it started, and the recorders capture across the wrap; any other recording (no
  locators, R at or past the right locator, or punch out applying) renders straight
  through the right locator as m5b-engine-record decided. The graph driver reads the
  recording's mode and range, set by the engine host for the life of the recording;
  once it ends, the document's locators and the cycle flag rule again.

### Master path

- Signal order (m5b-engine-master): each track's fader feeds its own meter
  (meter key `track:<id>`), and the track meters sum into the `master` bus. The
  master gain is applied to that sum, after every track and before the master
  meter (`master.meter`, meter key `master`), which is the realtime graph's
  output; the loudness meter of m5b-engine-load-loudness also sits after the
  master gain. The graph driver then adds the click and device-side SRC follows
  ("Click"). The tap order on the device path is: master gain, master meter (both
  in the graph), the driver's duck and rise, the loudness meter (on the driver's
  output span, Protocol v0 item 31), the click, device-side SRC. The loudness
  meter therefore reads what the listener hears from the session, never the click. The offline graph (`engine::compileDocument`) is the same up to the
  master bus, which is its output: the master gain applies there too, with no
  meter and no click, so offline and realtime renders agree.
- The master as a channel (m6c-engine-master-channel; decided by Fable,
  delegated by the maintainer, 2026-11-18, UI redesign 10.11; amends the M5b
  rule that the master holds a gain only): the full order is the master sum, the
  master inserts (stereo, `PluginNode(2, ...)`, in the order of `master.inserts`;
  a slot whose plugin did not load passes through, as on a bus), the master fader
  (`master.gain`: the gain, then the mute, ramped as a track's), the master meter,
  the driver's duck and rise, the loudness meter, the click, device-side SRC. The
  offline graph has the same inserts and fader. A muted master outputs silence
  in realtime and in an offline render; the master meter and the loudness meter,
  which follow it, read silence, while every track, bus and input meter before
  it keeps running. The click and the count-in are added by the graph driver
  after the graph's output, so the master mute never silences them (and the
  offline driver has none). The master still has no pan.
  The MixConsole's master strip (m6c-ui-master-channel) shows M (`master.set_mute`),
  the track strips' insert rack on the master's slots and e, which shows the master
  in the Channel zone; each is left out when `engine.capabilities` lacks
  `features.masterMute` or `features.masterInserts`.
- Buses (m5b-engine-buses-sends): a bus sums the tracks and buses that output to
  it and the sends that target it, then runs its inserts and its fader (gain, pan,
  mute) and feeds its meter (meter key `bus:<id>`). The meter legend lists the
  graph's meter keys in byte order, so `bus:<id>` entries come before `master`
  and the `track:<id>` entries (the `input:<trackId>` entries of armed tracks
  follow the graph's, as before); a client finds a meter by its key, never by
  its position. It outputs to the master sum or to another bus ("Channels and
  I/O"), so the master sums the tracks and buses that still output to it. The
  offline graph has the same buses without the meters. A bus is stereo: its
  sum, inserts and fader run on two channels (`TrackFaderNode(2, ...)`, linear
  balance pan).
- Sends (m5b-engine-buses-sends): a `SendNode` per send scales its source by
  the send level (ramped, like a fader) and feeds the target bus's input. A
  post-fader send taps the track's fader output (stereo); a pre-fader send taps
  the track's last insert (the player when it has none), so a mono track's
  pre-fader send is mono and the send node copies that channel to both
  channels of the bus at unity (send pan is not in M5b). The send node's
  parameters are its level, its enabled flag and its source's mute; a disabled
  send outputs silence.

### Click

- The click is generated by the graph driver at the session rate, added after the
  graph's output (so after the master meter and the loudness meter) and before device-side SRC, only
  while the transport is playing (and during a count-in, below). Beat n (a quarter note, 1920 ticks) starts at
  `TempoMap::toAudio(n * 1920)`; until a signature map exists (E-10) every fourth
  beat from tick 0 is accented. The burst is a 10 ms decaying sine, 1760 Hz
  accented and 880 Hz otherwise, from a table built off the audio thread; the
  tempo table reaches the audio thread like a graph (`clickInbox`, retired
  through `clickRetire`; latest wins, see "Queues"). No render, bounce or recording contains it: the offline driver has no
  click path. Its gain is `gainMilliDb` in [-60000, 0], default -12000.
- Count-in (m5b-engine-punch-count-in): the one other time the click sounds is a
  count-in, generated by the graph driver with the transport held: bars x 4 beats
  spaced by the tempo at the held position, the first beat and every fourth
  accented, at the click's current gain whether or not the metronome is enabled;
  the transport starts at the frame the next beat would fall on, within one sample.
  Beat k of the count-in falls `round(k x beatFrames)` frames after the count-in
  starts (`beatFrames` the session rate times 60000 over the tempo's milli-BPM, a
  fraction), and the transport starts `round(bars x 4 x beatFrames)` frames after
  it, splitting the device callback there as the cycle wrap splits a block. It is
  added at the same tap (after the graph output and the loudness meter, before
  device-side SRC), so no take, render or bounce contains it. Under device-side SRC
  it is counted in rendered session frames, so it is exact at the session rate and
  the device hears it through the output resampler. A pause (`transport.stop`)
  during the count-in ends it and the transport stays stopped.

### Realtime rules and enforcement

- The audio thread never locks, allocates, frees, logs, throws, or performs I/O.
  One exception, accepted for M0 on 2026-11-07 (Fable, delegated by the maintainer,
  who may overrule it; [ADR-0018](../../adr/0018-accept-juce-wrapper-locks-inside-hosted-processblock.md)):
  the locks JUCE's own hosting wrappers take inside a hosted plugin's
  `processBlock`, listed under "Locks inside a hosted plugin's `processBlock`"
  below. It is not a licence for SIANN's own code, and it ends when hosted plugins
  run in worker processes (Open questions, item 1). Catching what a hosted plugin
  threw out of `process()` ("siann-host", Hostile test plugin) is not SIANN
  throwing: the handler's cost falls only on the plugin that threw.
- Debug builds mark the audio thread with a thread-local flag; global `operator
  new/delete` and malloc hooks count a violation when called on a marked thread
  (`siann::rt::allocationViolations()`), which the tests that link
  `siann_rt_alloc_guard` assert is zero across the audio path.
- Clang RealtimeSanitizer (`-fsanitize=realtime`) runs in CI on platforms where
  Clang 20 or later is available (the Linux RTSan job; see "Build, test and CI").
  The sanitizer's realtime context is tied to `siann::rt::ScopedRealtimeThread`:
  in an RTSan build (`SIANN_RTSAN=ON`) its constructor and destructor call
  `__rtsan_realtime_enter` and `__rtsan_realtime_exit`. Every device (manual,
  fake, JUCE) opens that scope around each audio callback, so the graph driver's
  `process()` and everything it calls (nodes, recorder, disk streams, SRC) are
  checked without annotations. The fake device's pacing and stall sleeps run
  outside the scope, as a real driver's wait for the hardware would.
- `[[clang::nonblocking]]` is not put on `process()` or the callbacks: Clang's
  function-effect analysis then warns on every call to an unannotated callee
  (`std::function`, node virtuals, r8brain), which `-Werror` turns into a build
  failure across the whole graph; GCC and MSVC also warn on the unknown
  attribute. The runtime scope gives the same coverage.
- Tests that break the rules on purpose (the allocation guard's self-test, a
  callback that sleeps to test `stop()`) open
  `siann::rt::ScopedRealtimeSanitizerDisabler`, with the reason in a comment at
  each use; production code never does. Known-unavoidable calls would go in a
  suppressions file passed through `RTSAN_OPTIONS`, one documented reason per
  entry; there are none, so the job runs without one. Canaries (an allocation, a
  lock and a sleep inside the scope) must be reported, or the job fails.
- Diagnostics from the audio thread go through a lock-free log ring drained by a
  non-realtime thread (for example rtlog-cpp); spdlog is used only off the audio
  thread.
- Locks inside a hosted plugin's `processBlock`. SIANN takes no lock in
  `PluginInstance::process`, but JUCE's hosting wrappers do, and third-party plugin
  code is outside any guarantee. What JUCE 9.0.3 (pin `be29c81`) runs inside
  `processBlock`, read in full (`juce_VST3PluginFormatImpl.h`, `juce_VST3Common.h`,
  `juce_AudioProcessorParameter.cpp`, `juce_AudioUnitPluginFormatImpl.h`, and for
  the MIDI output they build, `juce_MidiMessage.cpp` and
  `juce_MidiDataConcatenator.h`); this list is the audit, repeated by
  m4-juce-formats on 2026-11-09 at the same pin (ADR-0018, Amendment 3), and a JUCE
  pin bump repeats it:
  - VST3, every block: the per-instance `SpinLock processMutex`. The main thread
    holds it across the plugin's `setActive` in `reset()` (a `kReloadComponent`
    restart), `prepareToPlay` (with `setupProcessing` and the bus arrangement) and
    `releaseResources`, and without `setActive` in `updateMidiMappings` (a
    `kMidiCCAssignmentChanged` restart) and `isBusesLayoutSupported`. VST3 forbids
    `process` during `setActive`, so something must keep them apart, and JUCE
    offers neither a try-lock nor a hook before the restart (`processMutex` is
    private; `processBlock` never calls `SpinLock::tryEnter`; the restart reaches
    SIANN's listener only after the work). While the main thread holds it the
    audio thread waits (`SpinLock::enter` tries 20 times, then yields in a loop):
    for a `setActive` restart as long as the plugin's `setActive` takes, an xrun
    on the affected block. Passing the block through instead would need a patched
    JUCE, which SIANN does not carry (see below). A `kLatencyChanged` restart
    takes no lock and calls no `setActive`. Between the two halves of a
    `kIoChanged` restart the plugin is inactive, `processBlock` does nothing and
    `process` passes its input through.
  - VST3, every block: `MidiEventList::events` is an
    `Array<Vst::Event, CriticalSection>`; `associateWith` clears the input and the
    output list (`clearQuick`, one lock each), two uncontended mutex takes per
    block, since only the audio thread touches them. A plugin that produces MIDI
    adds each event under the same lock (`events.add`), and the array grows, so a
    MIDI-producing plugin can allocate on the audio thread inside JUCE;
    `toMidiBuffer` then appends to SIANN's `juce::MidiBuffer`, preallocated since
    m4-plugin-node for `kMaxBlockOutputEvents` events of `midiEventBytes` (2048 × 9
    bytes), which grows past that. Each sysex event the plugin outputs allocates
    on its own, whatever the count (found by the m4-juce-formats re-audit,
    2026-11-09; ADR-0018, Amendment 3): `toMidiMessage (DataEvent)` calls
    `MidiMessage::createSysExMessage` (`juce_VST3Common.h:1506`), which mallocs and
    frees a `HeapBlock` of the event's size (`juce_MidiMessage.cpp:694`) and, for a
    message over 8 bytes, mallocs again in `MidiMessage::allocateSpace` (`:349`),
    freed once `addEvent` has copied the bytes. Notes and controllers fit the
    8-byte inline store and allocate nothing.
  - VST3, per MIDI event SIANN hands an instrument (m6b-midi-graph; ADR-0018,
    Amendment 4): `MidiEventList::toEventList` takes at most 2048 events of the
    `juce::MidiBuffer`. A note, a polyphonic pressure or a program change is
    `events.add`: one uncontended lock each, and the array grows on the audio
    thread until it holds the largest block the instance has seen, at most 2048
    events; `clearQuick` keeps the storage, so a size costs once. SIANN's input
    causes that growth and SIANN cannot size the array beforehand (it is private to
    the wrapper, with no call that reserves it). A controller, a pitch bend and a
    channel pressure go to the parameter the plugin maps them to
    (`processMidiMessage`): the mapping is an array read, one without a parameter is
    dropped, and one with a parameter takes a node from a storage of 8192 made in
    `prepareToPlay` (it allocates only past 8192 points in one block, all queues
    together), sets two atomics and runs `setValueWithoutUpdatingProcessor` with
    that parameter's `listenerLock`, as the output side below. `getMessage` keeps
    the three bytes inline.
  - VST3, per output parameter change: `outputParameterChanges->forEach` calls
    `VST3Parameter::setValueWithoutUpdatingProcessor`, which for a changed value
    runs `AudioProcessorParameter::sendValueChangedMessageToListeners` with that
    parameter's `listenerLock` (a `CriticalSection`) held while the listeners run:
    the plugin's own parameter listeners, then JUCE's `ParameterChangeForwarder`
    into `AudioProcessorListener::audioProcessorParameterChanged`, which is SIANN's
    adapter, which calls the event sink. So the sink runs on the audio thread under
    `listenerLock`, not under `getListenerLocked`. The lock is contended by the
    main thread's edits of the same parameter (`setValueNotifyingHost`, which the
    plugin's editor and `nudgeGain` use; SIANN's `setParameter` goes through
    `VST3Parameter::setValue`, which does not take it) and by `addListener` and
    `removeListener`, and held for the listener bodies. A restore
    (`setStateInformation` → `resetParameters`) takes it once per parameter whose
    value changed, on the main thread, while `process` is paused by SIANN.
  - A VST3 plugin that asks for a restart from the audio thread reaches
    `ComponentRestarter::restart`, which, off the message thread, calls
    `triggerAsyncUpdate`: a message allocation and a post to the platform queue
    (`InternalMessageQueue::lock`, a `CriticalSection`, on Linux; `PostMessage`
    on Windows; the run loop on macOS), on that plugin's behalf. A plugin that
    calls `AudioProcessor::updateHostDisplay` or `setLatencySamples` itself from
    the audio thread (a non-wrapper path) goes through
    `AudioProcessor::getListenerLocked`, a `CriticalSection` held for one array
    read and contended only by `addListener` and `removeListener`, which SIANN
    calls at construction and destruction, outside any `process` call; a hosted
    VST3's latency change arrives on the message thread instead.
  - Lock-free and allocation-free in the same path, verified: the parameter
    queues (`ParameterChanges` reserves at `initialise`; `ParamValueQueue` is one
    cached value), `CachedParamValues` (atomics), `parameterDispatcher.push` off
    the message thread (atomics), `updateTimingInformation` (no play head set) and
    `updateBypass` (SIANN never calls `processBlockBypassed`).
  - AU, per block when the plugin produces MIDI: `midiInLock` (a `CriticalSection`),
    taken by `processBlock` to swap the buffers and by the plugin's MIDI output
    callback (`handleIncomingMidiMessage`), which appends to `incomingMidi` under
    it: a `juce::MidiBuffer` that grows, so a MIDI-producing AU can allocate on the
    audio thread inside JUCE, as a VST3 can. Before that lock, inside
    `AudioUnitRender`, `renderMidiOutput` feeds each packet to
    `MidiDataConcatenator::pushMidiData` (`juce_AudioUnitPluginFormatImpl.h:2288`;
    found by the m4-juce-formats re-audit, 2026-11-09; ADR-0018, Amendment 3): its
    `pendingSysexData`, a `std::vector` reserved at 2048 bytes, grows for a sysex
    longer than that (`juce_MidiDataConcatenator.h:242`, `:248`), and the
    `MidiMessage` built from the sysex mallocs for one over 8 bytes (`:259`,
    `juce_MidiMessage.cpp:349`). The byte-stream extractor in front of it holds
    fixed-size state. `AudioUnitRender` itself runs under no JUCE lock; the AU
    wrapper's `lock` guards parameter calls on the main thread, not the render.
  - AU, per MIDI event SIANN hands an instrument (m6b-midi-graph): one
    `MusicDeviceMIDIEvent` before the render
    (`juce_AudioUnitPluginFormatImpl.h:1442` to `:1461`), no JUCE lock and no
    allocation. An AU that also outputs MIDI swaps SIANN's `MidiBuffer` with JUCE's
    under `midiInLock`, so the adapter puts a second preallocated buffer into that
    exchange and neither of the two grows below 2048 events.
  - Before `processBlock`, the calls SIANN's adapter makes for automation lanes
    (m6a-precision, "Precision contract" amendment 3), each taking no lock:
    VST3, the hosted parameter's `setValue` (`CachedParamValues::set` and
    `parameterDispatcher.push` off the message thread, atomics, as above); AU,
    `AudioUnitSetParameter` on the instance's `AudioUnit` handle, not JUCE's
    `AUInstanceParameter::setValue` (which takes `lock` and calls
    `AUParameterSet`, and stays on the main thread). ADR-0018 is unchanged: these
    are SIANN's calls, and its code still names no lock (`SiannNoLocks.cmake`
    covers the AU file too). What the AU does inside `AudioUnitSetParameter` is
    the plugin's own code, outside SIANN's guarantee like its render. An AU built
    with JUCE allocates there once per instance and calling thread, at the first
    changed value: its wrapper's `inParameterChangedCallback` is a
    `juce::ThreadLocalValue` (`juce_audio_plugin_client_AU_1.mm`,
    `SetParameter`). The hosting test counts allocations per block and allows
    that one, in the first delivering block only.
  No hosted plugin is in a driver graph in M0: no graph node wraps a
  `PluginInstance` (`siann-engine` runs a device since m4-engine-device, with no
  plugin in its graph until the M4 plugin node). The only callers of
  `JucePluginInstance::process` are the hosting tests, on a realtime-marked
  thread; `--open-editor` instantiates a plugin and never processes it. The
  exception is therefore latent in M0 and binds the M4 plugin node. Since
  m4-plugin-node the `PluginNode` processes hosted plugins in the driver's
  callback, timed into a per-instance `rt::CallbackTimer`, `--open-editor` is gone
  (editors open through `plugin.open_editor`), and a ctest check
  (`SiannNoLocks.cmake`) fails when `plugin_node.cpp`, `juce_plugin_host.cpp`,
  `clap_plugin_host.cpp` or `plugin_instances.cpp` (the plugin event sink, which
  runs under the hosting wrapper's locks) names a lock.

  The exception is accepted for M0 (2026-11-07, Fable, delegated by the maintainer;
  ADR-0018, amended the same day after review). Its conditions:
  - Scope: JUCE 9.0.3's wrapper code inside `plugin_->processBlock` as audited
    above, its locks and the allocation a MIDI-producing plugin can cause there,
    called from `JucePluginInstance::process` in `siann-host-desktop`. The scope is
    the audit, not a count: a JUCE pin bump repeats the audit before the pin
    moves, and a lock or allocation the audit does not list reopens the decision.
    SIANN's own code, the adapter included, takes no lock. No test can prove that
    today (the allocation guard sees allocations, not locks; RTSan does not build
    the desktop target), so it rests on reading `process()`: one `processBlock`
    call between two atomic stores, and buffers prepared at construction.
  - Bound: SIANN calls `prepareToPlay` and `releaseResources` only on an instance
    outside any live graph (construction, destruction). The waits with no bound of
    SIANN's are the plugin-initiated restarts during playback that hold
    `processMutex`: `kReloadComponent` and `kIoChanged` for that plugin's
    `setActive`, `kMidiCCAssignmentChanged` for a mapping copy. The `listenerLock`
    waits are bounded by the listener bodies (the sink's push to a bounded queue,
    and the plugin's own listeners); the MIDI lists' locks are never contended. A
    restart is rare and SIANN does not control it.
  - Latent in M0, binding for M4. No shipped path processes a hosted plugin in M0
    (see above), so the exception, the counter and the sink rule are not exercised
    by plugins in M0; the hosting tests are their only caller. Before a hosted
    plugin processes audio in a shipped path (the M4 plugin node), all of these
    hold: (1) the node calls `process` only from a `GraphDriver` callback, where
    the driver's `CallbackTimer` times it and `xruns` reports it, or from the
    offline driver during bounce and export, where no deadline exists and a wait
    only lengthens the render, and never both at once on one instance: the live
    graph pins its instances, and a `render.start` instantiates its own from the
    slots' state blobs ("Commands and jobs", Jobs v0, plugins), so no instance is
    ever driven by two threads ("Realtime and offline rendering use the same graph
    code"); (2) the event sink and the adapter's listener code push to
    `pluginEventAny` and do nothing else: never `setState`, `setParameter`,
    `stop()` or any call that waits for the audio thread, since they run under
    JUCE's `processMutex` and `listenerLock` (the deadlock argument under
    "Threads and waiting rules" depends on it); (3) MIDI
    output has a decision (taken 2026-11-08 by Fable, delegated by the maintainer,
    under the gate that proves MIDI output on `siann_test_plugin`): the first
    option. `JucePluginInstance` preallocates its `juce::MidiBuffer` for the 2048
    events Steinberg's limit allows (`ensureSize` for 2048 events of 9 bytes: a
    32-bit position, a 16-bit size and a three-byte message) and counts, per
    instance, the blocks whose output exceeded that (`midiOutputOverflows`, an
    atomic, in `engine.status`; JUCE's VST3 wrapper stops a JUCE-built plugin's
    output at 2048, so the adapter counts a block that reached 2048, where the
    events past it were lost, m4-plugin-node), accepting JUCE's
    `Array` growth as plugin-caused, and (ADR-0018, Amendment 3, 2026-11-09, after
    the m4-juce-formats re-audit) the allocations JUCE makes for every sysex event
    the plugin outputs (the VST3 and AU bullets above), which no preallocation
    reaches and SIANN cannot step in front of; the instance counts those events
    too (`midiOutputSysex`, an atomic, beside `midiOutputOverflows` in
    `engine.status`), by walking its `MidiBuffer` after `processBlock`, which
    allocates nothing; `ClapPluginHost`'s output event list is
    host-owned and bounded, its `try_push` refuses past capacity and the refusal
    is counted the same way, as are its `CLAP_EVENT_MIDI_SYSEX` pushes, so the
    field means the same for every format. The node drops the events after counting. Worker processes remain the remedy; (4) the
    protocol carries `xruns`, `maxCallbackMicros` and `unmeasuredCallbacks` in the
    engine's status once the engine process runs a device.
  - Visibility: the graph driver counts, on the audio thread with atomics only,
    device callbacks and callbacks that exceeded their period, and keeps the
    longest (`siann::rt::CallbackTimer`, which `siann-cli bench` also uses).
    `siann-cli play` and `record` report them as `xruns`, `maxCallbackMicros` and
    `unmeasuredCallbacks` (callbacks without a device rate, which no deadline could
    be checked against). `siann-engine` runs a device since m4-engine-device, and
    `engine.status` carries the same three fields from the driver's timer to any
    client (Protocol v0 item 18), so ADR-0018's condition 4 is met. `xruns` is a
    cumulative count, since the device started, of callbacks the driver timed over
    their period, never an xrun the device reported. Nothing
    consumes `pluginEventAny` in M0, and `restartRequested` also follows a
    latency-only restart (JUCE reports every restart's end as `programChanged` and
    `parameterInfoChanged`), so an xrun cannot be attributed to a restart from
    these counts; attribution needs per-instance timing of `process()` or a
    timestamped event log, both M4 follow-ups.
  - Not patched around: a JUCE patch using `tryEnter` in `processBlock` (pass the
    block through while the lock is held) is licence-compatible under ADR-0017 but
    is not carried: a maintained patch on a moving pin, for a wait that worker
    processes remove properly.
  - Not sanitized: the RTSan job builds the core without JUCE, the uncontended spin
    lock is one compare-and-swap the sanitizer cannot see, and the contended path is
    nondeterministic. If hosting ever runs under RTSan, the wrapper locks above go
    in the suppressions file, one reason each. No watchdog: a wait inside a
    callback is a deadline miss, counted, never a reason to stop the device.
  - Tests: "a VST3 restart during playback keeps setActive and process apart"
    stays the regression guard for what `processMutex` is for: no overlap, no
    allocation, blocks on both sides of the restart. "a restore waits for a block
    the plugin holds open" guards `ProcessingPause`'s wait; "a restart the plugin
    asks for reaches the sink as restartRequested" guards the event. Nothing
    measures the wait; a spin time is a wall-clock figure no deterministic test
    can bound.
  - Sunset: the exception is removed, not extended, when hosted plugins run in
    worker processes.
- `juce::AudioBuffer` is constructed over preallocated channel pointers (non-owning)
  and `juce::MidiBuffer` is preallocated with `ensureSize`, inside the desktop host
  adapter only.
- Realtime and offline rendering use the same graph code.

### Threading roadmap

- v1: one audio thread processes the graph in schedule order. Summation order is
  fixed.
- Later: a worker pool where the audio thread also processes nodes; per-node
  dependency counters precomputed at compile time; workers at realtime priority and
  joined to the device's audio workgroup on macOS; spin-then-wait. Introduced only
  when a deadline stress test passes. Output must be bit-identical to the
  single-threaded render on the same platform. Taskflow is not used (it allocates at
  runtime).

## Latency model

PDC determines graph structure, so it is part of compilation, not a post-pass.

- Every node reports `reportedLatency` (samples). Plugins report through their
  format API; built-in nodes report their own.
- Alignment happens at every summing input (bus inputs, aux returns, sidechain
  inputs, master). For each summing node, the compiler computes the accumulated
  latency of each incoming edge and inserts `compensationDelay = max - edge` on that
  edge. Pre-fader and post-fader sends are separate edges with their own latency.
- An instrument track is compensated like an audio track: its `MidiSourceNode` is a
  source (arrival latency 0) that emits the events of `[blockStart, blockStart +
  frames)`, the instrument's latency is its `PluginNode`'s reported latency, and the
  strip's edges get their compensation delay at the summing inputs. There is no
  lookahead reading of MIDI. (Corrected with m6b-midi-graph: the former text had MIDI
  scheduled earlier by the downstream compensation, which would have compensated the
  path twice.)
- Input monitoring uses a low-latency path that bypasses compensation delays (the
  monitoring path below says which edges).
- Recording offset: realtime playback is not latency-shifted, so what the performer
  hears trails the timeline by the total latency of the output path they monitor
  (master or a cue mix) plus the device output latency (plus output SRC latency),
  and what they play reaches the engine after the device input latency (plus input
  SRC latency). A captured block whose audio-thread timeline start is `t` is placed
  at `t - monitoredPathLatency - outputLatency - inputLatency - srcLatency`.
  `monitoredPathLatency` is the live graph's total latency (its output node's:
  the master path, latent inserts included), read when a take begins; the graph
  driver's `latency()` sums it with the device terms into `recordOffsetFrames`.
  A latency change during a take does not move it (until cue mixes, the master
  path is the only monitored path).
  Master inserts (m6c-engine-master-channel) sit after the last summing input,
  the master's: they get no compensation delay of their own (every edge into
  the master is aligned before them), and their latency adds to the graph's
  total latency and so to `recordOffsetFrames` and `monitorInputPathFrames`,
  like the latency of an insert on a bus every track passes through.
  A keyed insert (m6c-sidechain), on the master or anywhere, is a node with two
  inputs: the compiler aligns its main input and its key like any summing input
  (`compensationDelay = max - edge` on each), so a key that arrives later than
  the main signal delays the main edge into that insert, and that delay is part
  of the owner's path latency (for a monitored track it is part of the track's
  own inserts in `monitorPathLatency`; for the master it adds to the graph's
  total latency). m6c-sidechain tests it from the document: a track with a
  latent insert followed by a slot keyed by a second track carrying the same
  clip nulls to exact zero offline and through the graph driver, and still nulls
  when the latent insert is on the key's track instead.
  A captured MIDI event (m6b-midi-record) whose timeline sample is `t` is placed at
  `t - monitoredPathLatency - outputLatency (output SRC included) - midiInputDelay`,
  where `midiInputDelay` is the constant delay of MIDI input ("MIDI", Time): one device
  callback's frames at the session rate, plus `block + 2` session frames with
  device-side SRC. The audio `inputLatency` is no term. The sum is the MIDI take's
  `recordOffset`, read when the take begins (`LatencyReport::midiRecordOffsetFrames`).
- Device latencies are converted from the device rate to the session rate. Because
  backends disagree on whether reported latency includes the buffer, a loopback
  calibration (measured round trip) replaces `outputLatency + inputLatency` when
  available; the reported values are the fallback.
- The formula is the same in every monitoring mode. Input monitoring (auto or input)
  uses a low-latency path that bypasses compensation delays, which changes what the
  performer hears of themselves, not where the take lands. m5b-engine-monitoring
  tests this with a loopback `ManualAudioDevice` in each mode (`engine_record_test`
  "a take recorded while monitoring lands within one sample in every mode").
- The monitoring path (M5b, m5b-engine-monitoring). A track whose `monitor` is auto
  or input starts its strip with a `MonitorInputNode`: port 0 is the track's clip
  source, and each block it outputs either the clips or the device input mapped
  through `Track.input` (the block's input at the session rate,
  `ProcessContext::input`), crossfading over `fadeFrames` when it switches. The
  edges that carry only that track's signal are marked low-latency: its output
  edge (into the master, or into the bus `Track.output` names) and, per send, the
  send's edge into its bus (the edge from the strip into the send node has one
  input and so no compensation). On such an edge the compensation delay line keeps
  running and the output crossfades from the delayed signal to the undelayed one
  while the node passes input, and back while it plays clips again. The line stores
  none of the input: while the node passes any input it stores silence, and when
  the node is back on the clips it takes the strip's output back over `fadeFrames`.
  So a switch back to the clips (a punch-out, auto at the end of a capture, a start
  from stopped-and-armed) plays `compensation` frames of silence and then the
  compensated clips, faded in, never the performer's input a second time. The
  edges of a bus (into the next bus or the master) carry other tracks too and keep
  their compensation: a monitored track routed to a bus skips the compensation at
  that bus's input, but hears every later bus input's and the master's, so the
  other tracks of the bus stay aligned. The performer hears the input after the
  device terms, the SRC terms, the track's own inserts, the buses its output and
  sends pass through (their inserts and the compensation at their outputs) and the
  master path, never after the compensation that lines the other tracks up at the
  first bus or master input. The node decides per block on the audio thread (input
  mode always; auto when the transport is stopped on an armed track, or while the
  track captures), never through a republish, crossfaded over `fadeFrames`. A
  punch (m5b-engine-punch-count-in) switches at the capture's frames: the capture
  bank hands the gate the capture window, so without device-side SRC the node's
  crossfade starts at the first captured frame and its return at the first frame
  after the last one (the frame, not the block); with device-side SRC the input
  stamps run ahead of the rendered block, so it switches within one graph block of
  them. `engine.status` reports the round trip as
  `monitorRoundTripFrames = inputLatencyFrames + outputLatencyFrames +
  srcOutputLatencyFrames + srcMonitorFifoFrames + monitorPathLatency`:
  `srcMonitorFifoFrames` is the FIFO that carries the resampled input to the
  graph's fixed blocks while device-side SRC runs (0 otherwise), primed with the
  input resampler's lookahead, one block and four frames of silence so a step
  never waits for input; the input resampler itself adds no delay in sample
  terms (its lookahead is what the FIFO waits for, and the recorder's stamps
  account for it separately), so `srcInputLatencyFrames` is not a term of its
  own. `monitorPathLatency` is the largest over the low-latency edges of the
  latency at the edge's source (the track's own inserts) plus the latency from the
  edge's destination to the graph's output (the bus chain after it, its
  compensation included, and the master path), 0 with none (`LatencyReport`'s
  `monitorInputPathFrames`). `monitorRoundTripFrames` is null while no input is
  open. A monitored track without `Track.input`, or with one the open input does
  not cover, monitors silence: in input mode its clips are silent on playback. The
  coverage check (`port < channels` and `inputChannels <= channels - port`) cannot
  overflow for any port the document allows (0 to INT32_MAX). The record offset
  does not change with the mode. An instrument track's `monitor` follows the same
  three modes for its MIDI input (m6b-midi-input, "MIDI"): its `MidiInputNode` is
  part of the strip, its edges keep their compensation, and it is no term of
  `monitorRoundTripFrames`.
- A stopped engine (m5b-engine-monitoring): a live graph with a monitoring node (a
  `MonitorInputNode`, or a `MidiInputNode`, m6b-midi-input) is
  processed while the transport is stopped, with `ProcessContext::rolling` false:
  players output silence and keep their position, the playhead does not move, the
  meters publish and the click stays off, except a count-in ("Click"). A graph
  without one is not processed
  while stopped, as before. Because a graph that monitors is audible while
  stopped, a transport start (a locate that carries play, the production path)
  does not raise its whole output from zero: it raises only the edges leaving its
  sources (`PreparedGraph::startEdges()`, clip players and disk streams) over
  `fadeFrames`, so the monitored input keeps its level across a play or record
  start. A graph without one still rises as a whole. A locate while stopped
  ducks nothing in either case. Since a graph that monitors is processed while
  stopped, its plugin inserts run on stopped blocks too, so a plugin parameter set
  while stopped (and a hostile plugin's crash parameter) lands at the next
  processed block, and `xruns` and `maxCallbackMicros` cover that work.
  In the first callback that finds the transport stopped after a rolling block, a
  live graph that holds a MIDI source is processed for one more block with
  `rolling` false and its output discarded; in it each MIDI source sends the
  note-offs of its sounding notes at offset 0 (m6b-midi-graph). That block pushes no
  meters and moves no playhead. It does advance the compensation delay lines and the
  inserts by a block, so after a stop in a session with plugin latency the first
  latency's worth of frames played again misses a block, as in a monitoring graph. A graph that also monitors is processed while stopped
  anyway, and its first stopped block does the same.
- Latency change at runtime (VST3 `restartComponent(kLatencyChanged)`, CLAP
  `latency.changed`, AU property notifications) arrives on any thread, is forwarded
  to the command thread through `pluginEventRt` or `pluginEventAny`, and triggers a recompile with
  state migration. CLAP's `latency.changed` is a main-thread call and takes effect only
  after the host deactivates and reactivates the plugin, during which process passes
  input through.
- A global compensation limit (configurable) bounds delay line memory. Paths above
  the limit are flagged to the user and agents; they are not silently misaligned.
- Automation behind latency (m6a-lanes): a node evaluates its lanes at the
  timeline position of the audio it is processing, `blockStart + i -
  arrivalLatency(node)` for frame `i` of the block, where the arrival latency
  is the node's compiled one (the largest output latency of its inputs,
  recomputed by `recompile()`). So an automation point lands on the same audio
  sample whatever the plugin delay compensation in front of the node is.
  `ProcessContext` carries the node's arrival latency (`arrivalLatency`), set
  per node by `PreparedGraph::process`.
- Tests: a built-in `FakeLatency` node with settable and changeable latency; null
  tests across direct, send, aux and sidechain paths. Because a bus may output to
  another bus (m5b-engine-buses-sends), alignment happens at each bus input of a
  chain in turn: a three-level chain (track -> bus -> bus -> bus -> master) with a
  latent insert on each level nulls against a direct copy offline and in realtime.
  The sidechain path is tested twice: in the graph (a key edge into a node's
  second port, M1) and from the document (m6c-sidechain: a slot's `sidechain`
  compiled by `compileDocument` and by the playback engine, nulling to exact zero
  with the latent insert on either track, on a bus source and on a keyed bus or
  master slot).
- The main output pair, the test tone and the device-input meters (m5c-engine-io,
  Protocol v0 item 46) change no latency term: the pair shares the device's output
  latency, and the tone and the meters are outside the graph and PDC.

## Automation

### Precision contract

| Target | Precision |
|---|---|
| Built-in DSP | Sample-accurate (per-sample ramps) |
| CLAP plugins | Sample-accurate (events carry sample offsets), up to 1024 events a block beyond one per parameter; past that, a parameter's newest value lands at the start of the next block |
| VST3 plugins | v1 through JUCE: block-accurate. Later option: a direct VST3 host path passing `IParameterChanges` with sample offsets |
| AU plugins | Block-accurate (with sub-block splitting as a later option) |
| LV2 plugins (headless) | Block-accurate: a control port holds one value per `run()`; the last value of a block's events per port is set before the plugin runs (m7-headless-host) |

The documented precision is shown to users and agents.

The built-in targets (track and bus gain and pan, send level, master gain) are
what m6a-lanes delivers, sample-accurate. Plugin parameter values are not
document data (only the state blob is), so a lane on a plugin parameter is
m6a-precision's: it adds the `plugin_slot:<id>` target kind (`param` the
instance's parameter id string, values in the normalized domain), its per-block
or sample-offset evaluation and the measured precision of the table above.

M6a amendments (m6a-precision):

1. The target. A lane may target `plugin_slot:<id>`, a slot on a track or a
   bus, with `param` the instance's parameter id string as
   `plugin.set_parameter` takes it (`PluginParameterInfo::id`: a CLAP plugin's
   decimal `clap_id`, JUCE's parameter id for a VST3 or AU), 1 to 256 bytes.
   A point's `value` is an integer from 0 to 1,000,000, the normalized value
   in millionths, so no non-integer number enters the hash; it interpolates
   linearly in the normalized domain (`value / 1e6`). The document's codes are
   the other targets': an empty or longer `param` is `invalid_lane_target`, a
   slot that does not exist `unknown_target`, a value out of range
   `invalid_lane_points`; `automation.add_lane` answers `invalid_params` and
   `not_found` for them. `plugin.remove` gains the cascade `automation_lane`
   (it removes the lanes on its slot), and `track.remove` and `bus.remove`
   remove the lanes on the slots they remove. Whether the parameter exists is
   not document data: a lane whose `param` the loaded instance does not list,
   or a lane on a missing plugin, evaluates nothing, and the slot plays as
   without it.
2. Evaluation. The plugin's `PluginNode` holds the slot's reading lanes as
   curves, built on the control thread with the parameter's index, and per
   processed block, at the compensated position `s = blockStart -
   arrivalLatency` ("Automation behind latency"), hands the instance one
   `parameterValue` event per lane at offset 0 carrying the lane's value at
   `s`, every block, so the lane's value is what is heard (as for a built-in
   lane, a `plugin.set_parameter` value or a plugin's own edit of that
   parameter is overwritten by the next block). For an instance whose
   `capabilities().sampleAccurateParameters` is true (CLAP), it also hands one
   event at offset `p - s` for every point `p` with `s < p < s + frames`,
   carrying the lane's value at `p`. Where a point lands: the event reaches the
   plugin together with the input sample of its timeline position, after the
   PDC in front of the node (the convention of CLAP's and VST3's event
   offsets, which are relative to the block's input). The plugin's own latency
   `L` is not compensated for its parameter events: the host cannot know where
   inside its latency a plugin applies a value, so the delay compensation of
   the render moves the plugin's output back by `L` and a plugin that applies
   the value to its delayed output (siann_test_plugin's gain, `L` = 64) is
   heard from `n - L` in the compensated render, while one that applies it
   to its input is heard from `n`. A built-in lane behind the plugin on the
   same track evaluates after it and lands on `n`. "Heard from `n`" below is
   at the plugin's input, which is what the tests measure with `n - L`.
   Sample-accurate means: every point lands
   on its own sample, after PDC, whatever the block size, offline and realtime
   alike, so a step (two points at `n - 1` and `n`) is heard from `n`; a linear
   segment between points is stepped once per block with its corners exact
   (`CLAP_EVENT_PARAM_VALUE` carries no ramp). For any other instance the
   offset-0 event is all: block-accurate means the lane is evaluated at the
   block's first compensated sample and applied before that block, so a point
   at `n` is heard from the first block start at or after `n`, late by less
   than one block, and identical offline and realtime at one block size. The
   node's room for these events (one per lane and 1024 more) is allocated when
   the node is built; a point past it is not sent, and the next block's
   offset-0 event carries the lane's value. Beyond the node, the CLAP host's
   own bound is the table's (1024 events a block beyond one per parameter,
   past which a parameter's newest value lands at the next block's start).
   Pending `plugin.set_parameter` values go at offset 0, except for a
   parameter a lane reads, and the block's events reach the instance sorted by
   offset, then parameter index.
3. Delivery through JUCE (VST3 and AU). `JucePluginInstance::process` applies
   the block's `parameterValue` events before `processBlock`, the last one per
   parameter winning and offsets ignored; a block skipped while a `setState`
   holds the plugin out keeps them for the next processed block. VST3: the
   hosted parameter's `setValue` on the processing thread (JUCE 9.0.3
   `VST3Parameter::setValue` is `CachedParamValues::set` and
   `parameterDispatcher.push`, atomics only, and `processBlock` hands the value
   to the plugin at offset 0 of that block as `IParameterChanges`). AU: JUCE's
   `AUInstanceParameter::setValue` takes the instance's `CriticalSection lock`
   and calls `AUParameterSet`, which the audit below does not cover, so the
   adapter calls `AudioUnitSetParameter` on the handle JUCE exposes
   (`ExtensionsVisitor::AudioUnitClient::getAudioUnitHandle`) with the value
   scaled to the parameter's range, which it reads with
   `kAudioUnitProperty_ParameterInfo` at instantiation on the main thread, and
   `getParameter` answers the last automated value until the next main-thread
   `setParameter` or `setState`. Both calls are in the audit under "Locks
   inside a hosted plugin's `processBlock`" as SIANN adapter calls that take no
   lock; ADR-0018 is not changed. If the AU call could not be made without a
   JUCE lock, that would reopen ADR-0018 and be the maintainer's.
4. Shown to users and agents. `engine.capabilities` carries
   `features.automation.precision`: `builtin: "sample"` and, for each format
   in `features.plugins.formats`, `clap: "sample"`, `vst3: "block"`, `au:
   "block"`, `lv2: "block"` (the headless build, m7-headless-host) (one constant in `siann-host-api`); the MCP tool
   `describe_capabilities` returns it, and `docs/schemas/protocol-plugins-v0.md`
   carries the table with these definitions. Each instance's
   `sampleAccurateParameters` (the `plugin.instantiate` result,
   `engine.status` `plugins[]`) stays the per-slot fact. No protocol method is
   added. The lane header's tooltip that names the precision is
   `m6a-ui-automation`'s; until then the user-facing statement is the schema
   document.

### Lanes and evaluation

- Lanes store breakpoints in the document: the `automation_lane` entity of
  "siann-model" (schema, commands, limits). The compiler converts them into
  segments for the audio thread.
- Interpolation domains: gain in dB, pan linear, plugin parameters in the plugin's
  normalized domain.
- Evaluation: built-in targets per sample; hosted plugins per block or per
  sub-block.
- Segments (m6a-lanes; decided by Fable, delegated by the maintainer,
  2026-12-05). The compiler turns each pair of consecutive points
  `(p0, v0), (p1, v1)` of a lane into a segment; a lane with one point is a
  constant. For a frame `t` in `(p0, p1]` the value is
  `v0 + (v1 - v0) * (t - p0) / (p1 - p0)` in double, computed from `t` alone
  (a cursor may cache which segment `t` is in, but the value is never
  accumulated), so the result does not depend on the block size, a locate or a
  cycle wrap. The first changed sample of a segment is `p0 + 1` and it reaches
  `v1` exactly at `p1`. Before the first point the lane holds the first value
  and after the last point the last value. A lane with no points or with `read`
  false evaluates nothing: the entity's static value applies, bit for bit as
  without a lane.
- Gain and send level interpolate in dB and convert per sample with
  `10^(mdB / 20000)`; a segment with an end at minus infinity interpolates
  linearly in amplitude between the two ends' linear gains, so it is exactly 0
  at that end (and 0 throughout when both ends are). Pan interpolates linearly
  in pan units and goes through the fader's pan law per sample (constant power
  for a mono input, balance for a stereo one). Mute and solo-silence still
  silence the channel under a reading lane.
- One function evaluates this for the offline and the realtime graph: the lanes
  are compiled into the same `TrackFaderNode` and `SendNode` the two graphs
  share (`flattenAutomation`, keyed by target ref, used by `compileDocument`,
  `wireMix` and the playback engine), so the two renders are equal.
- While a lane reads a parameter, the lane's value is what is heard for it: a
  committed static value, or a gesture value sent on the parameter channel for
  that parameter, is kept by the node and not heard; the other parameters of
  the node (pan without a lane, mute) still follow the parameter channel. The
  one exception is an open write pass: its value is heard in place of the
  lane's (Write modes, item 5).

### Write modes

- Write, Touch, Latch and Trim passes capture values on the audio thread into
  `automationOutbox`. When the audio thread processes the gesture end (or transport
  stop) it pushes an end marker after the last captured value. The command thread
  accumulates values and commits one `automation.write_pass` command (one revision,
  one journal entry) only when it receives the marker, so no tail values are lost.

M6a amendments (m6a-write-passes; decided by Fable, delegated by the maintainer, 2026-12-05). They replace the plan that
assumed `Track.automation`, lane modes and a music domain; the lane is the
`automation_lane` entity of "siann-model", and the command is specified there
(M6a `automation.write_pass`). The passages on hold points and dropped values
(items 6, 7 and 7a), the Trim reference (items 4, 5 and 8), passes that end
together (items 8 and 9), a stop followed by a locate (items 4 and 6), the
passes running at `session.open` and shutdown (item 8) and a removed target
(items 2 and 8) were decided by Fable, delegated by the maintainer, 2026-12-19,
after the independent review of the feature.

1. Targets. A pass can be written on every lane target: `gain` and `pan` of
   `track:<id>` and `bus:<id>`, `level` of `send:<id>` and `gain` of
   `master:master`. Not only track gain and pan: the product goal is automation
   as in Cubase, where every channel has R and W, and the cost is small because
   all of them are the same `TrackFaderNode` and `SendNode` keyed by target ref
   in `flattenAutomation`, and each already has a gesture target ("Gestures";
   m6a-write-passes adds the one missing, `{ref: "bus:<id>", param: "pan"}`,
   which commits one `bus.set_pan`). Mute is not a lane target and a
   `plugin_slot:<id>` target takes lanes ("Precision contract", M6a amendments
   1) but no passes: arming either, or an `automation.write_pass` on it, is
   `invalid_params`. A lane edit on a plugin parameter during playback
   recompiles; only fader and send lanes are swapped into the live graph.
2. Arm state. A target `{ref, param}` is armed with a mode, `write`, `touch`
   or `latch`, and a `trim` flag that is valid with `touch` and `latch`. The
   key is the target, not a lane (a pass may create the lane) and not a track
   (buses, sends and the master are armed too). The arm state is engine session
   state, like `record.arm`: it is not in the document, not hashed, not
   journaled and not undoable; it is not saved, and it is empty after a session
   is opened or the engine restarts. A revision that removes an armed target's
   entity (a command, an undo, a rollback or an applied plan) disarms it
   and ends its running pass without a commit (item 8). At most 64 targets are armed (`too_many_armed`). Why not document state:
   arming changes nothing that is heard or rendered, so a revision per click of
   W would fill the journal and the undo history, move the document hash and
   stale every reviewed plan; undo would arm and disarm targets behind the
   user's back; and a reopened session must never overwrite automation without
   being asked. Cubase keeps W in the project and does not undo it either;
   SIANN keeps the second half and drops the first on purpose. What is durable
   about automation state is `read`, which is the lane's.
3. Protocol (docs/schemas/protocol-automation-v0.md, which this feature adds).
   `automation.arm {targets: [{ref, param}, ...], mode: "off" | "write" |
   "touch" | "latch", trim?}` sets or clears (`off`) the listed targets, 1 to
   64 of them, all or nothing, and returns the arm state; `automation.arm_state
   {}` returns it: `{armed: [{target: {ref, param}, mode, trim}, ...]}` sorted
   by ref, then param. A target pair the lanes do not take, `trim` with
   `write` or `off`, and a missing, mistyped or extra field are
   `invalid_params`; a target entity that does not exist is `not_found` (the
   master always exists); `too_many_armed`; `not_supported` on an engine
   without realtime playback. Every change of the arm state is published to all
   connections as `automation.armed` carrying the whole state. Closing a
   connection disarms nothing; it ends the gestures that connection holds
   ("Gestures"), which ends a Touch pass. `engine.capabilities` lists
   `features.automationWritePasses: true` and the two methods. Neither method
   is an MCP tool (session state, like gestures): an agent writes automation
   through the lane commands, `automation.write_pass` included, in a reviewed
   plan.
4. Passes. A pass belongs to one armed target and exists only while the
   transport rolls; with the transport stopped there is none, and
   `gesture.end` commits as in M5.
   - `write`: starts when the transport starts rolling, or at arming while it
     rolls; captures the parameter's value whether or not a gesture is open;
     ends at transport stop or disarm.
   - `touch`: starts at `gesture.begin` on the target, or when the transport
     starts with the gesture open; ends at the gesture's end, cancel or lease
     expiry, or at transport stop or disarm.
   - `latch`: starts as Touch; the gesture's end does not end it, and the last
     value is held until transport stop or disarm.
   - `trim` (with Touch or Latch): the captured value is the gesture's
     difference from its start value, in the target's unit, and what is heard
     is the entry's reference plus that difference, clamped to the target's
     range. The reference is the target's lane on the heard branch when the
     entry opens (while a plan preview is heard, the preview's lane, and the start
     value the preview's, as a gesture's: m5c-engine-audition-ticked; the pass
     still commits onto main, where its target must exist); it does not change while the entry is open, so the passes of
     one entry over a cycle do not add up: each writes reference plus
     difference. A new entry takes a new reference, which holds the earlier
     entries' committed passes; one begun while an earlier entry on the target
     still has a pass to commit opens when that pass is released. Whether the
     entry trims is decided when it opens, for all its passes. Trim needs a lane on the target that reads and has points when the pass
     opens, and a start value above minus infinity; otherwise the pass runs
     untrimmed and is reported with `trim: false`. A captured minus infinity
     writes minus infinity.
   - A locate or a cycle wrap while the transport rolls ends the pass at the
     last frame before the jump; a new pass starts after it if its start
     condition still holds (a Latch entry holds its value across it), so every
     pass covers one contiguous range and each cycle pass is its own revision.
     A stop wins over a locate that follows it before the next callback: the
     pass ends as stopped.
   - A pass in which no block was processed commits nothing.
5. Override. While a pass is open on a target, the pass's value (the gesture's,
   or the held one of Write and Latch, or reference plus difference under Trim) is
   what is heard for that parameter, whatever the lane holds and whether or not
   it reads. The override holds its last value until the graph compiled from
   the pass's revision is live, so nothing snaps back in between. A gesture on
   a target that is not armed keeps the rule of "Lanes and evaluation": under a
   reading lane it is not heard. While a Trim entry is open, the live graph
   evaluates the reference for that parameter, not the document's lane; a
   revision that changes the lane (the entry's own passes included) is heard on
   it only when the entry is released, and then the document's lane and the end
   of the override reach the node in the same block. No block is rendered with a
   pass's lane under its Trim override.
6. Capture (`automationOutbox` and `passInbox` in "Queues"). The dispatcher
   opens and closes passes on the audio thread through `passInbox`; the audio
   thread keeps a fixed table of at most 64 open passes. An open pass captures
   one record at its first block and then at each block whose value differs
   from the last captured one. Parameter values change only between blocks, so
   nothing is lost. The record's sample is the timeline position of the audio
   the node is processing at the start of that block, `blockStart -
   arrivalLatency(node)` and not below 0, the position at which the lane will
   be evaluated ("Latency model"). On close, transport stop, a locate or a
   cycle wrap the audio thread pushes the final value at the pass's last frame
   and then the end marker; both always fit because of the reserve. Nothing is
   captured while stopped and nothing allocates. When the driver is stopped or
   the device is lost, the control side drains the outbox and closes the open
   passes itself.
   Clarified by m6a-write-passes (2026-12-05), where item 6 left the details
   open:
   - The epoch and the rebind. `PassCommand {passId, epoch, slot, param,
     open | rebind | close}` names a node of the graph with `epoch`, as a
     `ParamChange` does: the audio thread holds a command for a newer epoch at
     the head of `passInbox` until that graph is live, and an entry bound to an
     epoch that is neither the live graph's nor its family's (a latency
     recompile keeps its family's slots) captures nothing. After every graph
     publication the dispatcher sends a `rebind` of each open entry with the new
     epoch and slot, so an entry follows its node across a recompile without a
     gap. Trim needs nothing on the audio thread beyond the override state a
     lane table may carry (item 9): under Trim the parameter channel carries
     the difference (item 5).
   - Entries and passes. A table entry stays open while its start condition
     holds (Write: armed; Touch: armed with the gesture open; Latch: from the
     gesture's begin until transport stop or disarm, item 4); each contiguous
     run of rolling blocks of an entry is one pass, numbered by the entry, and
     its records carry that number. So a stop, a locate or a wrap ends the pass
     and the next rolling block of the same entry starts the next one, with no
     round trip through the dispatcher and no block lost after the jump. The end
     reason is `stopped` whenever the transport is not rolling when the pass
     ends.
   - Dropped values. A value record carries `dropped`, the number of its
     entry's values replaced in the pending slot since the entry's previous
     record; the final value carries it when it supersedes a pending one. The
     end marker carries the pass's total.
   - Ordering. Each block the audio thread drains `paramInbox` before
     `passInbox`, and the dispatcher pushes a key's pending value (the override
     of item 5 included) before a `PassCommand` for that key in the same tick,
     holding the command back while that value waits; so a pass's first record
     holds the value the opening sent, never the one before it.
   - The last frame. A pass's last frame is the last frame it processed in the
     node's compensated domain, `blockStart + frames - 1 - arrivalLatency(node)`
     of its last block, not below 0; the final value is pushed at it. A record
     whose sample is not after the previous record's (a latency that grew, or
     the final value at the last captured sample) replaces that record's value:
     equal positions collapse, so captured positions strictly increase. `end`
     is the last frame, or the last point's position when that is later.
7. Thinning runs on the command thread before the commit, so the journal holds
   the thinned points and replay never thins. The first and the last captured
   point are kept. Between two kept points the captured point with the largest
   absolute deviation from the straight line between them is kept when the
   deviation is more than the tolerance (the earliest on a tie), recursively.
   The tolerance is 100 milli-dB for `gain` and `level` and 100 pan units for
   `pan`. A minus-infinity value counts as -144000 for the deviation and is
   always kept. Kept points keep their captured integer values. The audio
   thread's overflow count (item 6) and the captured points dropped here are
   reported together as `thinned`. The reference cases are a fixture generated
   by a script outside the code under test.

   7a. Hold points. A record means the value changed at that block; between two
   records it was held. Before thinning the command thread inserts, for each two
   consecutive captured points `(p, u)`, `(s, v)` with `u != v` (as integer
   point values), `s - p > holdFrames` and no dropped value before the later
   record, the point `(s - 1, u)`. `holdFrames` is the session's sample rate
   divided by 10 (integer division). A shorter gap is a moving fader and stays a
   ramp. Under Trim the holds are inserted on the differences. The parameter
   smoothing of a move is not captured: a jump after a hold is a one-frame step
   at `s`, where the pass was heard ramping over the gesture's ramp. Hold points
   are in neither `captured` nor `thinned`.
8. Commit. When the command thread receives a pass's end marker it commits
   exactly one `automation.write_pass`, on the branch that is heard (the
   auditioned branch, else main), with the actor of the connection that holds
   the gesture, else of the one that armed the target. `start` is the first
   captured sample and `end` the pass's last frame. `laneId` is the id of the
   lane that holds the target; when there is none it is derived from the
   target and not drawn at random: `lane_` followed by the first 16 lower-case
   hex digits of the SHA-256 of the UTF-8 bytes of `<ref>/<param>`, and, only
   if a lane on another target holds that id, of `<ref>/<param>#<n>` for the
   first `n` from 1 whose id is free. So the id is in the journaled command
   (replay is pure and reproduces the hash), the same pass on the same parent
   gives the same document hash on every machine and in every test, a redo
   restores the same id, and two branches that each create the target's lane
   agree on which entity it is. The engine converts a Trim pass before the
   commit: at each kept capture and at each reference point inside the range the
   point is the reference's value there (rounded as the command's guards are)
   plus the difference there (linear between captures), clamped, with an old
   minus infinity kept; the command never carries differences, and its guards
   come from the parent document, not from the reference. While a pass is
   open on its target `gesture.end` commits no `track.set_*`, `bus.set_*`,
   `send.set_level` or `master.set_gain` and returns `{revision: null,
   writing: true}`; a pass does not change the target's static value. After
   `session.changed` the engine publishes `automation.pass_ended {target,
   laneId, mode, trim, committed, captured, thinned}`; a commit the command
   refuses (`too_many_points`) drops the pass and reports `committed: null`
   with the `error`. A pass whose target no longer exists on the heard branch
   when its end marker arrives commits nothing and is reported with
   `committed: null` and `error.code` `not_found`; the engine does not convert
   or thin it. Passes whose end markers arrive in one tick are committed in that
   order, each its own revision with its own `session.changed` and
   `automation.pass_ended`, and published together as one lane table.
   `session.open`, `session.create` and an orderly engine shutdown stop the
   transport for passes: the running passes end as stopped and are committed
   into the session they were written in before its engine goes, as a recording
   is at `session.open`. At `session.open` and `session.create` no event is
   published for them. A crash commits nothing. (Clarified by m6a-write-passes, 2026-12-05: the field was
   named `revision` here, but an event's payload never reuses an envelope
   field's name and every event's envelope carries `revision`, the head at
   publication (protocol-events-v1.md, Event envelope), so it is `committed`,
   as in `gesture.ended`.) A pass's first and last points are its start and end
   values, which is what "Gestures" asked the journal entry to hold; a plain
   gesture commit keeps the end value only, as in M5.
9. Publish without a duck. A revision whose diff holds only `automation_lane`
   entries swaps the lane tables of the live graph and ducks nothing ("Two
   channels into the audio thread"); a Touch pass released while playing is
   followed by the old curve from the frame after `end`. A return time that
   ramps back to it is a follow-up (docs/harness/follow-ups.md).
   Clarified by m6a-write-passes (2026-12-05): the playback engine builds, on
   the control side, the curves of the new document for every fader and send
   node of the live graph whose lanes changed (`flattenAutomation`, keyed by
   target ref, so offline and realtime still evaluate the same segments) and
   hands the table to the audio thread through `laneInbox` ("Queues"). At a
   block boundary the audio thread swaps each node's curves with the table's
   (a swap of owned vectors: nothing allocates or is freed there) and returns
   the table through `laneRetire`; the control side frees the old curves.
   The graph, its delay lines, streams and instances stay live, and that
   acknowledgement is "the graph compiled from the pass's revision is live" of
   item 5. While a structural transition is pending or in flight, a lane-only
   revision takes the structural channel and the override waits for that graph.
   While a swap is unacknowledged it waits instead: the next table carries every
   lane changed since the last one sent, and nothing ducks.
10. Tests: capture with the realtime library's manual device and the rt alloc
    guard; the command and the thinning fixture in siann-command; one case per
    mode, on a track, a bus, a send and the master, in siann-playback; the two
    methods and the two events in the protocol tests with the parity tests; one
    Touch pass over the real engine with the paced fake device
    (.claude/milestones/M6a.json, `m6a-write-passes`).

## Gestures

- `gesture.begin(target)` → many `param.set` on the parameter channel →
  `gesture.end(target, finalValue)`.
- Only `gesture.end` creates a revision and a journal entry, containing start and
  end values (and the automation pass, if writing). The M2 playback engine
  records the end value only (see the M2 interim note under "Status"). M6a
  (m6a-write-passes; decided by Fable, delegated by the maintainer, 2026-12-05): while a write pass is open on the target,
  `gesture.end` creates no revision and returns `{revision: null, writing:
  true}`; the pass commits one `automation.write_pass` when its end marker
  arrives, which for Write and Latch is at transport stop, and its first and
  last points are the start and end values ("Automation", Write modes, item
  8).
- The control dispatcher owns open gestures and their overlay values (see "Two
  channels into the audio thread"), so a recompile never snaps a held fader back.
- A gesture is held under a client lease, not an update timer. Holding a fader still
  is a valid gesture (Touch writes a constant value). The lease ends when the client
  sends `gesture.end`, cancels, or stops renewing it; the gesture then commits the
  last accepted value and emits an event.

M5 amendments (m5-mixer, Protocol v0 item 24):

- The `param.set` above is `gesture.update {target, value}`. It runs on the command
  thread like every protocol method and reaches the control dispatcher through
  `controlInbox` (`PlaybackEngine::updateGesture`); it is never cached (latest wins)
  and never creates a revision. A direct path from the protocol thread to
  `controlInbox`, skipping the command inbox, waits until fader latency through the
  command thread is noticed (follow-ups).
- The protocol has no separate heartbeat. Every `gesture.*` request on the target
  renews its lease, and `gesture.hold {target}` renews it while the fader is held
  still; a lease not renewed for `leaseMs` expires on the command thread's next
  pump, and closing the connection that holds it ends it at once. Both commit the
  last accepted value with the server's actor and publish `gesture.ended`.
- `gesture.end` still commits one plain `track.set_gain`, `track.set_pan` or
  `track.set_mute` revision carrying the end value (the M2 interim note under
  "Status"), or one `master.set_gain` for the master target below. The start value is reported in `gesture.end`'s result and in
  `gesture.ended`, and it is the parent revision's value. That stays so
  (m6a-write-passes; decided by Fable, delegated by the maintainer, 2026-12-05): a plain gesture commit records the end value
  only, and a write pass records both as its first and last points.
- M5b (m5b-engine-master; decided by the main session under the maintainer's
  delegation (Fable rule), 2026-11-15): the target
  `{ref: "master:master", param: "gain"}` is the master gain, under the same
  lease rules; `gesture.end` commits one `master.set_gain`. The master has no pan
  target; its mute (m6c-engine-master-channel) is the command `master.set_mute`,
  not a gesture target, as a bus's mute is a command. It always exists as a target: while the `master` entity is
  absent its start value is 0, so `not_found` does not apply to it.
- M5b (m5b-engine-buses-sends): the target `{ref: "bus:<id>", param: "gain"}` is
  a bus fader and `gesture.end` commits one `bus.set_gain`; the target
  `{ref: "send:<id>", param: "level"}` is a send level and commits one
  `send.set_level`. Both follow the track fader's lease rules; an unknown id is
  `not_found`, and any other `param` on them is `invalid_params`.
- Plugin editors have no socket. Their gestures are owned by the plugin instance and
  end on the plugin's end event, on editor close, or on instance destruction. If the
  engine crashes mid-gesture, the session returns to the last durable revision.
- Plugin editor edits arrive as plugin-originated begin/edit/end events and follow
  the same rule.

## Time model

- Positions carry a domain: `AudioTime` (int64 samples) or `MusicTime` (int64 ticks,
  resolution 1920 ticks per quarter note or finer; never floating point).
- Audio clips default to `AudioTime`; MIDI notes and tempo-anchored content use
  `MusicTime`. Changing the tempo map moves `MusicTime` content and leaves
  `AudioTime` content in place.
- `TempoMap` and `MeterMap` support ramps in the model. M1 implements constant-tempo
  segments with step changes only; tempo ramps are deferred and rejected by
  validation until implemented.
- Tempo is stored as integer milli-BPM (120 BPM is `120000`, range 1 to 999.999
  BPM). Conversions use integer arithmetic only, through an internal superclock
  of 282,240,000 units per second, which every common sample rate divides. A
  tempo's superclocks per quarter is `round(282240000 * 60 * 1000 / milliBpm)`,
  ties to even. Results are therefore bit-identical on every platform.
- Conversions between domains are not exact in general. A conversion that lands
  between samples or ticks rounds to nearest, ties to even. Content keeps the domain
  it was placed in, so repeated conversions never accumulate drift. Shared fixtures
  cover the rounding boundaries.
- Timecode (all frame rates including drop-frame), Bars|Beats, seconds and samples
  are display and input formats, never storage formats.

## Sample rate and media

- The session sample rate is an invariant of a session. Changing it is an explicit
  command that converts every `AudioTime` value and every media file (offline), as
  one revision.
- Media whose rate differs from the session is converted offline at import
  (r8brain-free-src) and both the original hash and the converted hash are recorded.
  A failed conversion commits nothing. Changing the rate of an existing session is
  deferred; M1 does not offer it.
- New sessions default to the sample rate the output device actually runs at.
- Opening a session whose rate differs from the device: the engine first asks the
  device to run at the session rate (ASIO, CoreAudio nominal rate, WASAPI exclusive,
  ALSA). If the device cannot, for example WASAPI shared mode fixed at the OS mix
  rate, the engine plays through device-side sample-rate conversion (SRC). Backends
  differ in how "cannot" shows: ASIO falls back to a rate it supports on its own,
  while WASAPI exclusive mode and CoreAudio refuse to open at an unsupported rate.
  A refused open is therefore retried once at the device's own current rate, and
  only a device that opens at neither is an error. The session is never silently
  converted. A backend that would accept any rate and
  convert it itself (JUCE's WASAPI shared mode, "Windows Audio", which asks the OS
  converter with `AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM`) is not asked for the session
  rate: it is opened at its own mix rate, so the conversion is the engine's SRC and
  is reported, not the OS's default-quality converter.

### Device-side SRC (M2)

- The graph always runs at the session rate. SRC sits only at the device boundary:
  output SRC from session rate to device rate, input SRC from device rate to session
  rate. Offline render and bounce never pass through it.
- Pull model: the graph renders fixed-size session-rate blocks into a preallocated
  FIFO, and the output SRC consumes it to fill each device callback. The graph never
  sees a variable block size. The FIFO is primed to a fixed fill of one graph block
  before the device starts and kept there, so its latency is constant.
- The SRC library runs on the audio thread, so it must be allocation-free after
  setup and pass the realtime checks. Candidate: r8brain-free-src streaming mode
  (MIT), verified with the allocation hooks and RealtimeSanitizer before adoption;
  libsamplerate (BSD-2) is the fallback. M2 adopts r8brain on these three checks:
  - Allocations: the allocation-guard tests run `process()` on a marked audio
    thread and pump every SRC test through the guarded driver.
  - Locks and blocking calls: the allocation guard cannot see them, so this rests
    on a review of r8brain 6.5's source. Its only locks (`CSyncObject`, taken
    through `R8BSYNC`) guard the shared filter, filter-bank and FFT-object caches.
    They are taken only when a resampler is constructed or destroyed, which
    happens on the control thread. `process()` and `clear()` take none and make no
    system calls.
  - RealtimeSanitizer: the Linux RTSan CI job builds r8brain with
    `-fsanitize=realtime` and runs every `[src]` test (the direct `process()`
    test inside a realtime scope, and the sine, aliasing, impulse and
    record-offset tests through the graph driver on the manual device), both in
    the full ctest run and as an explicit `siann_realtime_tests "[src]"` step.
    Before the pull request, the job's commands were run as written in WSL
    (Ubuntu 24.04, Clang 20.1.8 from apt.llvm.org, CMake 3.28, Ninja): the
    `-Werror` build of the whole tree with `-fsanitize=realtime` (Catch2,
    dr_libs and r8brain included) succeeded, all 300 ctest tests passed with
    `RTSAN_OPTIONS=halt_on_error=1`, the `siann_rtsan_canary_*` tests saw
    RTSan's reports for `malloc`, `pthread_mutex_lock` and `nanosleep` (and
    none under the disabler), and `siann_realtime_tests "[src]"` passed (10
    test cases). RTSan reported nothing in r8brain's streaming path, so
    r8brain's adoption is final and libsamplerate is not needed. The CI job
    repeats this on every pull request and on `main`; a report there fails CI
    and is listed here with its fix.
    Before that run, a review against the realtime rules (not a sanitizer
    report) found and fixed these, none of them in SIANN's realtime path or
    r8brain: the fake device held the realtime scope across its pacing and
    stall sleeps (now per callback), a capture vector grew inside a
    fake-device callback (now reserved), the SRC test asserted inside its
    realtime scope (now after it), and two deliberate rule breaks in tests now
    run under the disabler.
- SRC latency (input and output filters plus the FIFO) is reported to the latency
  model. The record offset includes it, so recorded clips stay aligned.
- Recording through input SRC writes files at the session rate. Input monitoring
  through SRC has higher latency; the UI and agents are told when SRC is active and
  how much latency it adds.
- The user and agents see a "resampling" state with the device rate, session rate
  and added latency. Bypassing SRC is always possible by changing the device or its
  mode.
- Tests: sine and impulse through output and input SRC at 44.1 to 48 kHz and 48 to
  44.1 kHz, with frequency response, aliasing and alignment limits; record-offset null
  test through input SRC; the realtime-vs-offline parity test compares against the
  offline render passed through the same SRC. The limits:
  - Frequency response: the amplitude of a sine at 1 kHz, 10 kHz and 18 kHz is
    within +/-0.1 dB after the first second.
  - Aliasing and noise: the residual after subtracting the least-squares fitted sine
    is below -96 dB relative to the tone (it covers images, ripple and noise; float32
    and the attenuation of r8brain's 16-bit-class filter both leave margin). That
    measures in-band tones only. Aliasing proper is tested on both paths wherever
    they downsample. On output, a 48 kHz session on a 44.1 kHz device plays a sine
    between the device Nyquist and the session Nyquist (22.06 to 23.99 kHz). That
    tone would fold to the device rate minus its frequency. On input, a 44.1 kHz
    session on a 48 kHz device (the M2 exit setup) records a device-input sine in
    the same band, which would fold into the take at the session rate minus its
    frequency. In both cases, everything left of the tone (the folded tone and any
    other residue) must be below -96 dB relative to the tone.
  - Parity: the session played through the graph driver on the manual device with
    SRC active is sample-identical to `renderOffline()` passed through a
    `StreamResampler` primed and fed as the driver's output SRC is (lookahead and
    one FIFO block of silence, then whole graph blocks). The document is silent
    during the driver's start-up fade, so no tolerance is needed.
  - Alignment: an impulse at a session position that is integral at both rates lands
    on the expected device sample +/-1 (the peak of |x|, since the linear-phase
    filter pre-rings).
  - Record offset: the loopback null test through both SRCs places the impulse peak
    at its timeline position +/-1 sample.
- Implementation (M2): r8brain streaming mode, one resampler per channel, built on
  the control thread. At start the output resampler is fed its lookahead in silence
  and the FIFO is primed with one block of silence, so the output path delays the
  session by exactly `srcOutputLatency = lookahead + one graph block` and the first
  callback never renders more than its share. Each step renders one graph block into
  the FIFO and feeds the oldest block to the resampler, so the FIFO holds exactly one
  block between steps; the device-rate output carries over between callbacks.
  Because whole blocks are rendered, the playhead runs ahead of the audible position
  by the reported latency plus up to one block of carried output. Recording therefore
  does not stamp input with the raw playhead under SRC: the audio thread stamps it
  with the playhead-equivalent position (the timeline position the output path had
  reached for the matching device sample, plus the reported SRC latency), so the
  record-offset formula above places takes exactly.
- Playback streams from disk: a butler thread fills per-track ring buffers ahead of
  the playhead and refills on locate. Media is never fully decoded into RAM except
  for short files below a threshold.
- Underrun: the audio thread outputs silence for the missing samples, increments an
  underrun counter (not an xrun) and emits an event; it never waits.
- Peak data is a multi-resolution pyramid computed off the command and audio
  threads: on the jobs worker when a client first asks (Protocol v0 item 23), and for a
  recorded take in the pass that hashes it when it commits (M6b,
  m6b-commit-off-thread). It is cached beside the media.

## Recording

- Arming: `record.arm(trackId)`; input monitoring modes off / auto / input.
- Monitoring (M5b, m5b-engine-monitoring): `Track.monitor` is off, auto or input
  ("siann-model"), set by the command `track.set_monitor`. Input always passes the
  track's input through its strip (inserts, fader, meter) to the master; auto
  passes it while the transport is stopped on an armed track and while that track
  captures (it records and the transport plays), and plays the track's clips
  otherwise; off never passes it. The playback engine owns one monitor gate
  `{armed, capturing}` (two atomics) per track for its whole life, so a graph
  compiled before an arm and an arm made before a graph meet on the same gate. The
  engine host writes `armed` when it arms and disarms; the capture bank writes
  `capturing` on the audio thread each block for the slot the gate is bound to.
  A mode change is structural (duck-and-swap, one transition in flight). Offline
  rendering (`compileDocument`) ignores `monitor` and renders the clips. The head
  guard of a recording does not cover `monitor`: only a removal and `input` are
  refused; for an instrument track a removal and a change of its `midiInput` are
  (m6b-midi-record). An instrument track is armed on its MIDI input ("MIDI", MIDI
  recording), and auto passes its keyboard while it is armed and stopped or records.
- During recording the audio thread pushes input blocks into `recordOutbox`; a writer
  thread writes them through to disk as BWF (RF64 above 4 GiB) and rewrites the header
  every 500 ms by default, so a crash leaves a readable file and loses less than the
  criterion's second. The flush to stable storage runs off the drain loop (M6b,
  m6b-writer-stall): the writer keeps draining the ring while a flush is in progress,
  and `durableFrames` counts only frames a completed flush covers. The ring holds at
  least 5 s at the session rate.
- The writer side of a take (built by m6b-writer-stall) is two threads. The writer
  thread drains the ring, appends, and each `checkpointInterval` (500 ms, read from
  the clock in `Recorder::Options`) rewrites the header and hands the file to the
  operating system; it reports the take's start (`onStart`). The flush thread then
  waits for stable storage, moves `durableFrames` to the frames the header named when
  that flush was asked for, and reports them (`onCheckpoint`). One flush runs at a
  time: while one is late the header is still rewritten, and the next flush is asked
  for once it is done. A flush that fails ends the take as `disk`, as a failed write
  does. `stop()` writes the rest, waits for the flush in progress, then makes the
  whole file durable. On Windows the flush uses a file object of its own (a second
  open of the take, which therefore shares writing): a duplicated handle shares the
  writer's file object, whose operations Windows runs one at a time, so the writer
  would wait for the flush.
- The ring of a take is `5 * sessionRate` frames rounded up to a power of two:
  262,144 at 44.1 and 48 kHz, 524,288 at 96 kHz, 1,048,576 at 192 kHz. The playback
  engine sizes the capture bank with it unless `Recorder::Options::ringFrames` is
  set; 16 stereo slots preallocate 32 MiB at 48 kHz and 128 MiB at 192 kHz.
- Punch, pre-roll and count-in (M5b, m5b-engine-punch-count-in):
  (a) punch `{in, out}`, pre-roll `{enabled, bars}` and count-in `{enabled, bars}`
  are engine state; the punch range is the document's locators and nothing else;
  with no locators the punch flags have no effect.
  (b) The record position R is fixed when `transport.record {enabled: true}` starts
  a recording at playhead P: R = left when punch in is on, locators exist and
  P < left, else R = P. Punch out applies when it is on, locators exist and
  R < right. Changing the flags or the locators during a recording affects the
  next one.
  (c) The take holds exactly the input frames that land in [R, right) (right only
  when punch out applies): the audio thread keeps frames whose stamp minus
  `recordOffset` lies in that window, mid-block at both ends, so the clip lands on
  [left, right) to the sample. The window's start is set when punch in applies,
  pre-roll applies or a count-in applies; otherwise capture starts with the first
  playing block, as before.
  (d) At the punch-out the recording ends as `transport.record {enabled: false}`
  does (`endedBy` stop, one revision, committed on the engine host's tick) and
  playback runs on; the cycle wrap stays suspended until `captureActive` clears,
  as m5b-engine-record decided, so a punched-out recording with cycle on runs
  through once and makes no second take.
  (e) Pre-roll and count-in apply only when the recording starts from a stopped
  transport; started while playing, capture begins at once as today.
  (f) Pre-roll starts playback at S = the frame of tick(R) - bars x 4 x 1920 on the
  tempo map, clamped at 0; capture still begins at R; auto monitoring plays the
  clips until R.
  (g) Count-in holds the transport at the position playback starts from (the
  playhead P, or S when pre-roll is on too), then starts ("Click"); that is the
  record position R only when punch in does not apply, since with punch in
  applying playback runs from P and capture begins at R = left.
  `transport.stop` during the count-in ends the recording with empty takes, which
  go to `trash/`.
  (h) A bar is four quarter notes until a signature map exists (E-10).
  (i) Loop recording is m6b-loop-takes ("Loop recording" below). With punch out
  applying, (d) holds and there is no second pass.
- Loop recording (M6b, m6b-loop-takes; decided by Fable, delegated by the maintainer,
  2026-12-20). A recording that starts with cycle on, locators set, R before the right
  locator and no punch-out applying loops over [left, right), fixed for that
  recording: a change of the cycle flag or of the locators takes effect when it ends.
  The audio thread wraps at the right locator as it does without a recording, and each
  recorder keeps capturing, so a track's take file is still one contiguous run of the
  input. The passes are cut from it at commit. With C0 = `startPosition -
  recordOffset` and L = right - left, pass 1 is the clip `clp_<takeId>` at C0,
  `sourceStart` 0, length right - C0; pass n (from 2) is `clp_<takeId>_<n>` at left,
  `sourceStart` (right - C0) + (n - 2) x L, length L, the last one shorter. All share
  `med_<takeId>`. Pass n is on lane n - 1. The pass that is heard, the last that
  reached the right locator (or the only one), is unmuted and the others are muted.
  The take manifest carries `loop {left, right, pass}`, written with the take's start,
  so a recovered take is cut the same way. Punch in, pre-roll and count-in apply
  before the first pass only. The record state carries `loop` and each take's `pass`,
  and `record.changed` is sent when the engine host's tick sees a new pass (wraps
  between two ticks are one event).
  In detail: the audio thread stamps the input of a loop recording with positions
  that run on over its wraps, so the capture window and the take file know of no
  wrap. The wraps count from the first recorder that runs, so a wrap while the takes'
  files are still being made (a recording started while cycling) is no pass. The pass
  a frame belongs to is the one its timeline position (the stamp less
  `recordOffset`) lies in, not the one the playhead was in when it arrived: the first
  `recordOffset` frames captured after a wrap are the end of the pass before it. That
  is what makes a complete pass exactly [left, right), also for a range shorter than
  the offset. The manifest's `startPosition` is that place plus `recordOffset`, and
  the take's TimeReference that place. A take that goes on after an overflow has its
  own `loop.pass`; its clip ids count from its own first pass and its lanes go on from
  the pass. A pass an overflow cut in two is two clips on one lane, muted or heard
  together. The `pass` of the record state is the playhead's while the take runs, and
  the pass of its last frame once it ended.
  The heard pass is chosen per track, over the takes that commit together. Takes
  recovered one at a time (`record.recover_take`) are each decided alone: when a
  crash leaves several takes of one track, which needs an overflow in the loop
  recording before it, each accepted take has its own heard pass, and the user mutes
  the one not wanted. The ID of a loop recording's take has at most 48 characters, so
  that `clp_<takeId>_<n>` is an entity ID; other takes keep 60.
- Disk full or write failure stops recording, keeps everything written so far, and
  reports an error.
- A `recordOutbox` overflow (the writer fell behind the audio thread) ends the take:
  the audio thread captures nothing more for it, so the take ends at the last frame
  before the block that did not fit and stays one contiguous run of the input. A
  take is never resumed after the gap, and the gap is never filled with silence; the
  recording goes on in a new take (M6b, m6b-overflow-continue; decided by Fable,
  delegated by the maintainer, 2026-12-20): under `transport.record` the engine
  host's tick ends the overflowed take (`endedBy` overflow) and begins a new take on
  the same track and slot, its manifest durable first, while the transport plays and
  the other tracks record on; the new take's start position gives the gap. It keeps
  the `recordOffset` the recording started with, also when an edit changed the live
  graph's latency meanwhile: the punch window is expressed with that offset, and one
  offset keeps the gap exact. After 8
  continuation takes on one track in one recording that track captures nothing more
  and the recording goes on for the others; when no track captures any more, the
  recording ends as at any early end. Every take of the recording commits in its one
  revision. A failure to begin the new take is a write failure and ends the whole
  recording: the overflowed take keeps `overflow`, and the takes it cuts short are
  `disk`. `siann-cli record` still ends at the overflow. The dropped blocks are
  counted (`Recorder::Result::overflows`, `Recorder::overflowed()`), and the owner
  stops the take once `Recorder::captureEnded()` is true.
- Across that restart (m6b-overflow-continue): auto monitoring keeps passing the
  input. The engine host holds the slot's monitor gate on
  (`CaptureBank::holdCapture`, one atomic the audio thread reads) from the start of
  the recording until it ends or the track has used its 8 continuation takes, so the
  track does not flip to its clips between the overflow and the new take. The new
  take's capture window is [the default, the recording's `until`): it begins at the
  next block, whatever the punch in was, and a punch-out still ends it at its frame.
  `siann-engine`'s `--record-ring-frames N` (each capture ring's frames) and
  `--test-writer-stall-millis M` (the writer of the first take sleeps once for M ms)
  are test-only, as `--test-wedge`, and force an overflow in the launch test.
- The ring is sized for the writer's worst stall in wall time, so a device paced
  faster than real time needs a proportionally larger ring.
- Before the first sample is written, the engine durably writes a take manifest
  (`media/recording/<takeId>.json`: session, track, start position, sample rate,
  channels, record offset, generation) and records into
  `media/recording/<takeId>.wav`. The butler periodically records the last frame
  boundary known to be on disk.
- On start after a crash, the engine scans `media/recording/`, trims each file to its
  last complete frame, flushes it, and offers an idempotent `record.recover_take`
  command per take. Accepting it moves the file into content-addressed media and
  commits the clips; rejecting it moves the file to `trash/`. Uncommitted takes are
  never deleted automatically.
- Implementation (M2): the manifest is `siann.take_manifest.v1`. The recorder's
  writer thread records the timeline position of the first frame in the manifest
  before writing any audio, so audio on disk always has a known position. Commit
  and recovery are the same operation: repair the file, move it into
  content-addressed media (durable before the journal record), then commit
  `media.add` and `clip.place` as one revision; if the commit fails, the file moves
  back and the take stays pending. Opening a session lists pending takes.
- Take files are 32-bit float BWF (M6b, m6b-rf64): RIFF/WAVE with a fixed 702-byte
  header, then the audio. The chunks, in order: `JUNK` (28 bytes at 12, reserved for
  `ds64`), `bext` (602 bytes at 48, EBU Tech 3285 version 1: Originator `SIANN`, the
  local date and time the file was made, the rest zero, no coding history), `fmt ` (at
  658), `fact` (at 682) and `data` (at 694). The TimeReference of `bext` is the take's
  timeline position in samples (`startPosition - recordOffset`, 0 when negative),
  written before the first audio frame.
  The switch (EBU Tech 3306): a header rewrite writes RF64 when the file's bytes less
  8 pass the limit of a 32-bit size, 0xFFFFFFFF. The magic is then `RF64`, `JUNK`
  becomes `ds64` with the 64-bit RIFF size, data size and sample count and an empty
  table, and the RIFF size, the data size and `fact` hold 0xFFFFFFFF. Until that
  rewrite the file keeps its last valid RIFF header.
  `repairWav` takes the frames from the file's size and rewrites the size fields only,
  so `bext` is kept. It repairs this layout below the limit, as RF64 (which stays
  RF64) and killed between the limit and the switch (the repair writes `ds64`), and
  the M2 layout (a 56-byte header: `fmt `, `fact`, `data`), which is never written
  for a new take. An M2 file whose sizes would pass the limit is refused
  (`decode_failed`): its header has no room for `ds64`, and the M2 writer never made one.
  One limit stays for a take above 4 GiB: the DAWproject exporter cannot package it
  (its zip writer has no ZIP64).
- A take can be capped at a number of frames (`Recorder::Options::maxFrames`):
  the audio thread stops capturing after exactly that many frames, mid-block if
  needed, without allocating. After each checkpoint has been flushed, the
  flush thread reports the frames now durable in the WAV header
  (`onCheckpoint(durableFrames)`), so the owner can publish how much of the take
  a crash would keep; the final checkpoint at stop is reported too.
- A take can also be given a capture window [from, until) in stamp positions when
  it starts (`Recorder::start`'s `CaptureWindow`, m5b-engine-punch-count-in); the
  audio thread keeps only frames inside it without allocating, and
  `captureEnded()` is true once the window's end has passed, which the engine
  host's tick answers by ending the recording (`endedBy` stop).
- `record.stop` creates exactly one revision: new `MediaSource` entries plus new
  clips (`record.commit_take`). Undoing it removes the clips and media references;
  recorded files are never deleted by undo or rollback. Unreferenced takes move to a
  trash folder inside the session and are purged only by an explicit command.
- The record offset follows the latency model.
- Recording through the protocol (M5b, m5b-engine-record; Protocol v0 item 28).
  The graph driver owns a fixed-capacity capture bank (`GraphDriver::Options::
  capture`, 16 slots of at most 2 channels by default): each slot is a
  preallocated `Recorder` with a channel map `{port, channels}` into the device
  input and an atomic armed flag, so a track is armed and disarmed while the device
  runs, with no allocation, lock or blocking call on the audio thread. Every
  callback meters each armed slot (peak and RMS per channel, into atomics the meter
  publisher reads), whether the transport plays or not; a slot's recorder keeps
  frames only while it records and the transport plays. `attachRecorder` stays for
  `siann-cli record`.
- A track's input is document data (`Track.input`, "siann-model"); arming is engine
  state, as cycle is. `transport.record {enabled: true}` begins one take per armed
  track (`beginTake` with `recordOffset = recordOffsetFrames` of the running
  device and the live graph, so a latent insert on the master path counts),
  starts their recorders, then the transport, so capture starts at the
  playhead with the first playing block. `transport.record {enabled: false}`,
  `transport.stop`, `transport.locate` (before it moves the playhead), a lost device
  and a write failure end every take of the recording at once (an overflow ends one
  take and the recording goes on, above) and commit them as one revision
  (a `media.add` and a `clip.place` per take with audio, each clip at
  `startPosition - recordOffset`; a loop recording has a clip per pass, "Loop
  recording" above): this is the `record.stop` above. The engine
  prepares them on a worker (`prepareTakes`) and commits in a later tick
  (`commitPrepared`, below); `siann-cli` does both in one call (`commitTakes`). A take that
  captured nothing moves to `trash/`.
- Take names: the `media.add` of a committed take carries a `name`, so the media of
  a take is named in the document as an imported file's is (M5b `Media.name`), and a
  client titles its clips with that name instead of `med_<takeId>`. The name is
  `<track name>_<NN>` ("Vox_01", "Vox_02"), as Cubase names a recorded event: the
  maintainer is a Cubase user, and beside a loop pass's lane word the title reads
  "Vox_02 · Take 3" (UI redesign 3.5), where a name with the word "Take" in it
  would say it twice. `NN` has two digits, zero-padded, and more past 99
  ("Vox_100"). The track is the one the take's clips go on, read from main's head
  when the take commits (for a take recovered onto a new track, that track's name,
  which is the take id); a later `track.rename` does not rename the media. Each `/`
  and `\` of the track's name becomes `-`, so the name never reads as a path (an
  export may use it as a file name). A track name that is empty or only spaces
  gives `Audio_<NN>`, Cubase's name for an unnamed track's events. The track's part
  is cut to 230 bytes at a whole UTF-8 character, the same cut whatever the number,
  so the name always fits the 255 bytes of a media name and the numbers of one
  track name count on. The number is one more than the highest among the media of
  main's head whose name is exactly that track part, `_` and 1 to 18 decimal
  digits, however padded (a name a user gave counts: after "Vox_007" comes
  "Vox_08"), and the takes of one commit count on in the order they commit, so the
  engine gives no two media of the document the same take name; 01 when there is
  none. The number is not a counter kept anywhere: a take an undo removed frees its
  number, and the commands of the revision hold the name, so a replay, a save and a
  reload give the same one. `media.rename` changes the name as any media's. A MIDI
  take has no media and no name.
  Decided by Fable, delegated by the maintainer, 2026-12-27.
- Every end is named: `endedBy` is `stop` (asked for, `maxFrames` reached, or the
  capture window's end passed at a punch-out),
  `overflow` (a block did not fit the ring; `overflows` > 0), `disk` (the writer
  thread caught a failure of the WAV writer or of the manifest; what was written so
  far is kept and repaired at commit; also a take that a write failure elsewhere in
  the recording cut short: another take's, or a continuation take that could not
  begin) or `device` (the device stopped while
  recording). The recorder reports `stop`, `overflow` and `disk` itself; the engine
  host sets `device`, and `disk` on the takes cut short. The manifest keeps `endedBy` and `overflows` (optional, so a
  manifest written before M5b still reads), and the commit result and
  `record.changed` repeat them. The writer thread never lets an exception escape: a
  failed append, checkpoint, close or `onStart` ends the take with `disk`, and the
  audio thread captures nothing more for it.
- Pending takes are the takes in `media/recording/` that are neither being recorded
  nor committing.
  `session.sync` and the auth reply list them (`pendingTakes`); `record.recover_take
  {takeId, accept, trackId?}` commits one in the same revision shape or moves it to
  `trash/`, both idempotent: an accept is a job whose result carries the revision, a
  repeated accept answers the same job while it runs and afterwards a done one with the
  revision that committed the take, a repeated reject finds nothing left to move and
  answers the same.
- A recording's tracks while it runs (decided with m5b-engine-record, after review):
  the tracks being recorded keep existing and keep the input their takes began
  with. The engine host sets a head guard on the `Session` (`Session::
  setHeadGuard`) for as long as it records; every revision that would become
  main's head (commit, plan apply, merge, rollback, undo, redo, whichever method or
  MCP tool asked for it) passes it before it is journaled, and one that removes a
  recorded track or changes its `input` (an instrument track's `midiInput`,
  m6b-midi-record) is refused with the stable code
  `track_recording`; nothing is committed, and the recording goes on. A branch
  commit is not main and is not checked; merging it while recording is. Other
  changes to a recorded track (name, gain, clips) go through. Refusing was chosen
  over ending the recording first: an edit should not silently cut a take short,
  and the client can end the recording itself and retry.
- Defence in depth: if a recorded track is gone anyway when the recording ends, the
  takes on tracks main still holds commit as one revision, and the orphan take stays
  pending with its `trackId` (one failing `clip.place` no longer leaves every take
  of the recording uncommitted). `record.recover_take` accepts it onto the track
  `trackId` names (`not_found` when main has none), or without `trackId` onto a new
  track `trk_<takeId>` (named after the take, with its channels, added last) in the
  same revision as its `media.add` and `clip.place` (`session::TakePlacement`);
  rejected, it goes to `trash/` as any take.
- The commit prepares each take off the command thread (M6b, m6b-commit-off-thread;
  follow-ups, "Before M6b: recording", item 7): once the take is closed, a worker
  repairs it, hashes it streamed in bounded memory (the content hash stays the SHA-256
  of the whole file, so it cannot be gathered while the header is rewritten) and
  writes its peak pyramid; the move into `media/` and the revision then happen on the
  command thread in the journal's commit order. Between the end of the recording and
  its revision the record state says `committing`: the head guard stays, and
  `transport.record {enabled: true}` is `invalid_state`. `record.recover_take {accept:
  true}` prepares a take the same way, as a job: the protocol server answers every
  request from its handler, so the reply carries a `jobId` at once, as
  `media.import`'s does, and the job's result carries the revision.
- What follows from that (m6b-commit-off-thread):
  - Preparing is one sequential pass in buffers of 1 MiB that feeds the SHA-256 and the
    peak pyramid. The pyramid is a cache: a take longer than a pyramid holds, or a
    failure to write it, does not stop the commit, and the first peaks request then
    computes it (or fails) as for any media.
  - A failed preparation or commit leaves every take of the recording pending and ends
    `committing`. `shutdown()` cancels the preparation and leaves the takes pending; a
    pyramid already written for an uncommitted take is removed again.
  - `session.open` and `session.create` wait for the preparation and commit into the
    old session before the new one is bound, as they commit a running recording:
    what was captured is not left behind because another session was opened.
  - `record.arm` stays allowed while committing: the takes' files are closed and the
    capture bank is free, and the armed set is not part of the commit.
  - A take that commits is not pending yet and not recoverable: `record.recover_take`
    on it is `invalid_state`, as on one being recorded, and so is `{accept: false}`
    while the take's accept job runs.
  - Recover jobs run on the jobs worker and are cancelled with the imports by
    `session.open`, `session.create` and the server's stop; their takes stay pending.
- The long-run criterion ("Production-level criteria") is checked by
  `scripts/long-record-run.js` (M6b, m6b-hour-run): it records 16 tracks through the
  protocol, commits an edit every 10 s, kills `siann-engine` at a seeded random time
  (between `--kill-after`, 10 s by default, and the run's length; the recording ends
  there, so the gate's run passes a `--kill-after` near the hour), restarts it on the bundle, accepts the pending takes and writes a report
  (`siann.long_record_report.v1`, `docs/schemas/long-record-report-v1.md`). Its
  verdict is a pure function of that report with the criterion's numbers as
  constants: 16 takes recovered, each losing at most one second of frames at its
  rate, every acknowledged revision in main's history, every recovered clip readable
  to its last frame. An overflow ends a take and begins another, so it makes more
  than 16 takes and fails the run. Run without a kill, it stops the recording and
  asks that the stop ended every take and that its clips reach the transport
  position read just before the stop. The verdict does not judge the run's length or
  device: the gate's evidence states them from the report. The hour itself is the maintainer's (gate
  `long-run`); CI runs the same script for shorter times on the fake device.

### siann-cli realtime commands (M2)

The headless CLI drives the realtime engine for tests, benchmarks and manual runs.
Every command prints one JSON object; exit codes stay 0, 1 (error with a code) and
2 (usage).

- `devices` lists output devices as `{type, name, isDefault}`; the device id
  accepted by `--device` is `"<type>/<name>"`. `--device fake` selects a paced
  software device with loopback (`FakeAudioDevice`), so every command runs on CI
  without hardware. A CLI built without JUCE (the dev preset) reports
  `no_audio_backend` for every real device instead of failing to build; device
  failures report `no_device` or `device_open_failed`. Three options shape a run on
  the fake device and are a usage error without `--device fake`: `--fake-speed N`
  paces it N times faster than real time (long runs in less wall time; device time
  is unchanged), `--fake-input counter` replaces loopback input with a counter
  (each input sample is `(frame mod 2^24) * 2^-24`, exact in float32 and
  continuous across blocks), so a take's content can be checked sample by sample,
  and `--fake-callback-nanos N` times the driver's callbacks with a clock that
  advances N ns per reading, so every callback "takes" N ns: a known deadline miss,
  or none, driven through to the report.
- `play <bundle> [--seconds S] [--buffer F] [--device ID]` plays from the start
  (default: to the document end) and reports `framesPlayed` in device frames,
  disk-stream `underruns`, SRC underfill as `srcUnderruns`, the driver's deadline
  misses as `xruns` with `maxCallbackMicros` and `unmeasuredCallbacks` (the graph
  driver times every device callback with `siann::rt::CallbackTimer`, atomics
  only; `record` reports the same), the resampling state and the latency report.
  An xrun here is a callback the driver timed over its period, a slow callback;
  it is never an xrun the device reported. `unmeasuredCallbacks` are callbacks
  without a device rate, which no deadline could be checked against, so a `"0"`
  in `xruns` never hides them.
- `record <bundle> --track ID [--seconds S] [--take-id ID] [--ready-file P]`
  attaches a recorder while the driver is stopped, starts the device with the
  transport stopped, begins the take with `recordOffset = recordOffsetFrames` of
  the opened device, starts the recorder (its first frame marks the take start),
  then plays. `--seconds` count from the start of the transport: the recorder is
  capped at S seconds of session frames, so the take is exactly `S * rate` frames
  long (the device run is only bounded above, a second past that). Without
  `--seconds` it runs until SIGINT / Ctrl+C. Then it stops and commits the take as
  one revision. A recorder overflow ends the take early (see Recording): the run
  stops, `overflows` is reported, and the take, shorter than `--seconds`, is still
  committed. With `--fake-speed N` the recorder ring holds N times its default (5 s at
  the session rate), at most 16 times, so the writer keeps the wall-time headroom it
  has at real time. `--ring-frames N` (m6b-writer-stall; tests only, at most 2^26, a
  usage error without `--device fake`) sets the ring instead, not scaled by the
  speed. The result's `ringFrames` (a decimal string) is the ring's capacity, the
  frames asked for rounded up to a power of two.
  `--ready-file P` is a readiness signal for tests and supervisors: P is replaced
  atomically with `{takeId, startPosition, durableFrames, overflows}` (decimal
  strings; `startPosition` null until known) when the take start is marked (from the
  recorder's writer thread) and after every checkpoint (from its flush thread);
  after the final checkpoint `durableFrames` equals the take's `frames`, and
  `overflows` above 0 says the take ended on an overflow. The file is not flushed to
  stable storage (`io::replaceFile`), so writing it cannot hold the recorder up, and
  a reader may hold it open meanwhile. A failed write is retried at the next
  checkpoint and never stops the recording.
- `info` lists pending takes; `recover <bundle> <takeId>` commits a pending take
  (the same operation as the commit after recording).
- `bench <bundle> --tracks N --buffer F --seconds S [--rate HZ]` generates the
  bundle when it does not exist (N tracks, one clip each on one shared generated
  sine), checks the track count of an existing one (`bench_track_mismatch`), plays
  it and reports `callbacks`, `xruns` (deadline misses: callback time above
  `frames / deviceRate`, measured around the device callback), `maxCallbackMicros`,
  and `underruns` and `srcUnderruns` separately. A run that cannot measure deadlines
  fails instead of reporting zero xruns: `bench_rate_unknown` when the device
  reports no sample rate, `bench_no_callbacks` when no callback ran.

## MIDI

- `siann-midi` (pure C++): event types with sample offsets inside a block and
  `MusicTime` positions in the document. Internal event format is MIDI 1.0 in v1.
  The document stores its own form of the same channel voice messages
  (`model::MidiEvent`, "siann-model"; `siann-model` does not link `siann-midi`), and
  the graph converts (m6b-midi-graph). Corrected with m6b-midi-model: UMP (MIDI 2.0)
  values do not fit the stored event (7-bit data), so they would need a second event
  form beside it, which is an addition to the command schemas and the document format.
- MIDI reaches a plugin in its block's event list (m6b-midi-graph); edges carry audio
  only. Node types: `MidiSourceNode` (clip playback), `MidiInputNode` (device input),
  `MidiFxNode`. An instrument is a `PluginNode` with an event source, not a node type
  of its own (corrected with m6b-midi-graph).
- `MidiDevice` interface in the host layer (CoreMIDI, WinMM/Windows MIDI Services,
  ALSA sequencer). Device input reaches the audio thread through a lock-free queue
  with timestamps converted to sample offsets.
- MIDI thru, recording MIDI takes, and MPE are in scope; MPE ships after basic MIDI.
- M6b (decided by Fable, delegated by the maintainer, 2026-12-20). Before M6b the
  engine has only `siann-midi` and the `MidiDevice` interface. M6b builds, in order:
  the document (`m6b-midi-model`: the track kind `instrument`, whose first plugin slot
  receives the track's MIDI and gives it its audio; `MidiClip`; `Track.midiInput
  {port, channel}`, an index into the engine's open MIDI inputs); playback
  (`m6b-midi-graph`: MIDI events in a block's event list, `MidiSourceNode`, the
  instrument track compensated at the summing inputs like an audio track, note-offs at
  every stop, locate, wrap and graph swap); input (`m6b-midi-input`: a scripted fake device and
  the desktop host's, one `midiInbox` per open device, thru by the monitoring modes,
  all-notes-off after a drop); and recording (`m6b-midi-record`: MIDI takes written
  through to disk, committed as `MidiClip`s in the recording's one revision, one per
  pass in a loop recording). The track kind `midi`, `MidiFxNode`, MIDI output to
  devices and MPE are not in M6b. No MIDI UI is in M6b: the mockup draws none, and
  that is a question for the maintainer.
- MIDI playback (m6b-midi-graph, decided with the feature under the same delegation):
  - A block's event list carries a second kind, `BlockEventKind::midi`, beside
    `parameterValue`: `data0` is `status | data1 << 8 | data2 << 16`. Events are in
    non-decreasing `sampleOffset`; at one offset parameter values come before MIDI.
  - Flattening (`flattenMidi`, `siann-engine`, one function for the offline and the
    live graph): an event of an unmuted clip is at `toAudio(position + tick)`, the
    tempo map's own rounding, never at a sum of rounded parts. A key the clip still
    holds at its end gets a note-off at the sample of `position + length`. Clips go in
    the order of (start sample, id) and the list is sorted stably by sample, so stored
    order is kept within a clip and, where one clip ends on the sample the next
    starts, the first one's note-offs come first. A muted or removed clip is absent.
    Clips of one track share its keys: overlapping clips are merged event by event, as
    if one player played both.
  - What is played: `MidiSourceNode` emits the events of
    `[blockStart, blockStart + frames)`. A start inside a note does not sound it, and
    no controller before the start position is chased.
  - The keys that sound (`HeldNotes`, one bit per channel and key) live in the plugin
    instance's entry of the instance table, beside its pending parameters and timer,
    not in the node, so they outlive a graph: a note-off ends a key however many
    note-ons it had, and a note-on of velocity 0 is a note-off. The node sends the
    note-offs of every sounding key at offset 0, before any other event, in the first
    block it processes in a graph, in the first block after a locate or a cycle wrap
    and whenever a block does not start where the last one ended, and in the block
    processed after a stop ("Latency model", A stopped engine). So after a graph swap
    the new graph's node ends what the old one started, and a note is not started
    again in its middle; a recompile for a latency, whose nodes are shared with the old
    graph, does the same (the graph tells its MIDI sources when it processes its first
    block). A plugin that stops being its track's instrument while it holds keys gets
    their note-offs from its own `PluginNode` at its next processed block. A bypassed
    plugin processes none, so a bypass while keys sound silences them at once and
    their note-offs arrive in the first block after the bypass is taken off.
  - The strip of an instrument track is `MidiSourceNode` (silent audio), the plugin of
    the first slot in document order with the source's events, the other slots, then
    the fader like any track. The events are handed over only when that slot is not
    bypassed and its instance reports `midiInput`. A track with no slot, or whose
    first slot is bypassed, missing or takes no MIDI, is silent: no error and no count.
    An instrument track has no disk stream; what it monitors is its MIDI input (below).
  - A block holds at most `kMaxBlockOutputEvents` (2048) MIDI events. When it would
    hold more, the rest are dropped and counted (`engine.status` `midiEventsDropped`,
    since the device started). Note-offs are kept before other events: a note-on is
    taken only while there is room left for the note-off of every key that ends inside
    the block, so a drop never leaves a note sounding. Which events a too full block
    loses depends on the block size, so only such a session can render differently
    offline and live. The count is the live device's: a render does not report its own.
  - The default render length counts MIDI clips as it counts audio clips, muted ones
    included.
  - What a plugin outputs as MIDI is counted and dropped, as before
    (`midiOutputOverflows`, `midiOutputSysex`); it reaches no other node.
- MIDI input (m6b-midi-input):
  - Devices. `MidiDevices` lists the inputs as `{id, name}` and makes a `MidiDevice`
    for one of them; the id is the platform's (JUCE's identifier), stable while the
    device stays plugged in, and the name is for display. Open inputs are engine state,
    not document data: they outlive `session.open` and an audio device change, and a
    new engine process has none open. An open input sits on a port, its index in the
    last selection, and `Track.midiInput.port` names that port. At most 8 ports
    (`kMaxMidiInputs`) are open at once; a track on another port hears nothing, which
    is no error and no count. A device that disappears is closed and its port stays
    empty, the other ports keep theirs; plugged in again, it is opened by a new
    selection.
  - Delivery. The driver's callback thread pushes `{host time, 1 to 3 bytes}` into its
    device's `midiInbox` (1024 events, allocated when the device opens) and does
    nothing else; only channel voice messages enter (no sysex, no clock). The audio
    thread adopts and gives back an inbox through atomics, never waiting, and the
    control side frees one only after that.
  - Time. A callback that starts at `now` takes the events with a host time in
    `[prev, now)`, `prev` being the start of the callback before it, and puts each at
    the session frame `round((time - prev) * rate)` of its own block, at most the last
    frame. So an event sounds one block after it arrived, at a constant delay, instead
    of being quantised to blocks. An event at or after `now` waits in the inbox; one
    before `prev` lands at offset 0 and is counted (`midiLateEvents`). The first
    callback after a start takes `prev = now - frames / rate`. What waited in an inbox
    while no callback ran is discarded at the start, its channels ended as below. With
    device-side SRC the callback's frames are counted at the session rate and the event
    waits one SRC step (`block + 2` session frames) more, so its delay stays constant
    although a callback renders a varying number of steps. The event's timeline sample
    is the rendered block's start plus its offset. That is one callback (and the SRC
    step) after the frame the device rendered when the event arrived, so a recording
    takes that constant delay off with the output path's latency ("Latency model",
    Recording offset; m6b-midi-record).
  - Thru. A live instrument track with a `midiInput` and a `monitor` other than off has a
    `MidiInputNode` between its `MidiSourceNode` and its first slot. The node passes its
    port's events of its channel (0: all) by the rules of audio monitoring
    ("Recording"): always in input mode; in auto while the transport is stopped on an
    armed track, and while the track records, for the frames of its monitoring window
    (MIDI recording, Thru across the record start: open from the record press, not
    from the take's capture window).
    `PluginNode` merges one block's events by offset; at one offset the parameter values
    come first, then the clips' events, then the input's. The limit of 2048 events holds
    for the merged list, note-offs kept first, the rest counted in `midiEventsDropped`.
    A render builds no such node.
  - The keys held from an input are kept apart from the clips' keys, in the plugin
    instance's entry like them. A stop, a locate, a cycle wrap and a graph swap end the
    clips' keys only: a key under the performer's finger sounds on. The input's keys
    get their note-offs at offset 0 when the node stops passing input, when the track's
    port or channel changed, and when the track has no such node any more. The plugin
    sees one stream, so a clip that ends the same key on the same channel ends it for
    both.
  - Overflow and loss. A push into a full inbox drops the event, counts it
    (`midiInboxDrops`, per device) and marks its channel. The next callback takes
    everything that waited and then sends all-notes-off (CC 123, value 0) on the marked
    channels. A closed or lost device does it at offset 0 on all 16 channels. Each track
    that hears the port gets, for its channels, the note-offs of the keys held from the
    input and then the CC 123, so a plugin that ignores the controller holds no note
    either; a plugin that follows it also ends the clips' notes on that channel. CC 120
    and 123 to 127 from a device do the same.
- MIDI recording (m6b-midi-record, decided with the feature under the same delegation):
  - Arming. `record.arm` on an instrument track needs a `midiInput` whose port holds an
    open MIDI input; no audio input is needed. It answers `not_found` without the
    track, `no_input` without a `midiInput` or with a port that holds no open input,
    and `invalid_state` while recording or when more instrument tracks would be armed
    than there are MIDI capture slots (16). `transport.record {enabled: true}` needs an
    open audio input only when an audio track is armed. An armed instrument track whose
    port closes or is lost stays armed and records nothing more (its take goes on, as
    after an outbox drop), while stopped too: the record state lists it, and
    `transport.record` starts its take, which commits nothing without an event. It
    records again once an input opens on its port, with no new `record.arm`. Unlike an
    audio track past the open input, it is not disarmed by the port's loss, nor by a
    recording's end; one whose `midiInput` a new head removes is disarmed, one
    whose `midiInput` changed is armed on the new one (not while recording).
  - Capture. The graph driver owns a `MidiCaptureBank` of 16 preallocated slots, each
    an armed `{port, channel}` in one atomic, a `MidiRecorder` and the track's monitor
    gate. Every rendered span hands the bank the span's MIDI input block
    (`MidiInputBank::span`) with `captureStamp(position)`; a slot whose recorder
    records keeps, while the transport plays and inside its capture window, the events
    of its port and channel (0: all), each stamped `stamp + offset`, and pushes them to
    its `midiRecordOutbox` (8192 events, SPSC, preallocated); a full outbox drops the
    event and counts it (`overflows`), and the take goes on. After the span's events
    the slot stores the stamp it has captured up to. A slot writes its gate's
    `capturing` and a window as an audio slot does, so auto monitoring of an
    instrument track follows its recording; the window's start is the one the host
    gave the slot (`MidiCaptureBank::monitorFrom`), the capture window's when it gave
    none. The engine host always gives the open start (Thru across the record start).
    The MIDI recorders count for the loop's
    first wrap (`loopBegun_`) as the audio ones do.
  - The window. A MIDI take keeps the events whose position (stamp less its
    `recordOffset`) lies in `[R, until)`: its window always starts at `R +
    recordOffset`, also without punch in, pre-roll or count-in, since an event placed
    before R was played to what preceded the record position. Its start position
    (the manifest's `startPosition`) is the first captured span's stamp, that window
    start at the earliest. Under a punch-out its window ends at `right +
    recordOffset`, its own offset, so an audio take's and a MIDI take's windows end
    apart; the recording ends at the punch-out once every take's window has passed,
    and no take is cut short of `right` by another's.
  - Thru across the record start. Auto thru of an armed instrument track follows the
    record enable, not the take's window: the keyboard sounds whenever the track is
    armed and the transport is stopped or recording, and a recording runs from the
    record press (`transport.record {enabled: true}`) to its end, a punch-out's frame
    included. The track's monitoring window is therefore open from the record press in
    every case, and closes at `right + recordOffset` under a punch-out:
    - Without punch in, pre-roll or count-in thru carries on from stopped into
      recording (and starts at once when record is pressed while playing), a chord
      held while record is pressed is not cut, and a key struck in the first
      `recordOffset` frames sounds. Decided by Fable, delegated by the maintainer,
      2026-12-21: Cubase never cuts a held note nor mutes the keyboard at a record
      start.
    - With a count-in or a pre-roll from stop thru stays open through the count-in,
      the pre-roll and R: a chord held through them gets no note-off, at R or
      anywhere, and a key struck before R sounds. Accepted by the maintainer,
      2026-12-21. It replaces the rule of the same day by which the monitoring window
      then started at `R + recordOffset` (#209), which cut the chord as the transport
      started and kept the keyboard silent up to R.
    - With a punch-in it is the same, from stop and when record is pressed while
      playing before `left`: thru is open from the record press, through the run up to
      the punch and over it. Before the press an armed auto track that plays is not
      recording and passes no input, as before. Decided by Fable, delegated by the
      maintainer, 2026-12-22: the engine records from the press (its record state says
      so, and the take waits for its window), a performer plays along with the bars
      before the punch, and no rule that closed thru there could spare a chord held as
      record is pressed. An audio track still switches at the punch (tape-machine
      monitoring, "Recording"): its input replaces its clips, while an instrument's
      input is merged with its clips' events (Thru), so the track plays its clips up
      to the punch with the keyboard beside them and nothing is lost by opening early.
    The capture window is the same in every case, so the take is too: a key struck
    before R is placed before R, heard and not recorded; a key held over R is in the
    take from its note-off on, which the commit drops as a note-off without its
    note-on. The input's keys end (note-offs at offset 0) when the recording ends while
    the transport plays on, as whenever the node stops passing input.
  - The take file. A MIDI take is `media/recording/<takeId>.json` (the take manifest,
    `kind: "midi"`, `channels` 0) and `<takeId>.midi`, `siann.midi_take.v1`
    (`docs/schemas/midi-take-v1.md`): a 16-byte header (`SIANNMID`, version 1 as a
    32-bit little-endian integer, 4 zero bytes), then fixed records of 16 bytes,
    `{kind (1 event, 2 position), status, data1, data2, 4 zero bytes, stamp int64}`,
    little endian. The manifest is durable when the take begins, before any event. The
    take's writer thread drains the outbox into memory, and every `checkpointInterval`
    (500 ms) appends the events and then a position record (the stamp captured up to,
    read before the drain) and flushes the file to stable storage; `durableFrames` is
    the timeline frames the last flushed position record covers. `stop()` writes the
    rest and a last position record. A failed write ends the take as `disk`, as for
    audio. A torn last record is trimmed when the file is read, as `repairWav` trims a
    frame, and the take ends at the last position record: events after it are dropped.
  - Commit. The events become `MidiClip`s (`session::midiClips`, a pure function of the
    manifest, the events, the end position and the tempo map): a clip from `tick(R)`
    (`R = startPosition - recordOffset`) to `tick(end - recordOffset)` on the take's
    track, its events at `tick(position) - tick(R)`. A note-on of velocity 0 is a
    note-off; a note-off whose key is not sounding in the clip (its note-on fell before
    the start) is dropped; a key still sounding at the clip's end gets a note-off (velocity
    0x40) at the end; CC 120 and 123 to 127 end the channel's sounding keys. A clip holds
    at most 65,536 events: more commit as consecutive clips, cut at the tick of the
    event that would not fit with the note-offs its sounding keys need, by the same two
    note rules (a note held over the cut ends there and its later note-off is dropped).
    The first clip of a take is `mclp_<takeId>`, a later pass `mclp_<takeId>_<n>`, and
    a part after a cut adds `_p<k>` (from 2); a MIDI take's id has at most 40
    characters, so these are entity ids. A take with no event, or whose range is shorter
    than one tick, commits no clip and goes to `trash/`. The MIDI takes of a recording
    commit in the recording's one revision with its audio takes (`commitPrepared`), one
    `midi_clip.place` (with `lane` and `muted` for a loop) per clip, so one undo removes
    them. A MIDI take has no media entity: after the revision is journaled its event
    file and manifest move to `trash/` (never deleted), and undo touches no file.
    `revisionOfTake` finds a committed MIDI take by its first clip.
  - A damaged take. The manifest and the event file are read back after a crash, so
    their values are checked before any arithmetic: `startPosition`, `recordOffset`,
    the end position and a loop's `right` within the timeline's range (2^42 frames
    either way), the sample rate within the conversions' range, and at most 65,536
    passes, counted from the first pass of the recording (`kMaxMidiTakePasses`). A take
    that fails a check is `invalid_take` at `prepareTake` and in `midiClips`: nothing
    is committed, no file moves, and the take stays pending for
    `record.recover_take` to reject. An event whose stamp lies outside the take is
    left out, whatever its value. A loop recording of more than 65,536 passes does
    not commit for the same reason.
  - Loop recording. Passes are cut by position against `[left, right)` after the
    offset, as audio passes are: pass 1 from `tick(R)` to `tick(right)`, pass n at
    `tick(left)` to `tick(right)`, the last to the end; each pass up to the last gets a
    clip, also one without events, on lane n - 1, the heard pass unmuted by the rule of
    m6b-loop-takes. A note held over a wrap ends at its pass's end, and its note-off in
    the next pass is dropped. A pass shorter than one tick gets no clip.
  - Crash safety. After a kill a MIDI take is pending like an audio one;
    `record.recover_take` commits it in the same shape up to its last durable position
    record, so at most the last checkpoint interval is lost.
  - The record state and `pendingTakes` carry `kind` (`audio` or `midi`) per take; a
    MIDI take's `channels` is 0. `engine.capabilities` reports
    `features.midiRecording` (with `features.recording`). The executable's
    `--test-midi-script <file>` (test-only, with `--midi-device fake`) plays a JSON
    list of `{nanos, bytes}` from the input's open, so a launch test can record MIDI
    and kill the engine.

## Channels and I/O

- Every track, bus and plugin slot has a `ChannelLayout` (mono, stereo, and layouts
  up to the surround formats added later). Routing targets carry channel offsets.
- `IoPort` models physical device inputs and outputs; `RouteTarget` can point at a
  bus, a track input or an `IoPort`.
- Panning is defined by a `PanLaw` and a channel matrix, so surround is additive.
  M1 default: mono sources use constant power (center -3 dB); stereo sources use
  linear balance (unity at center, the far side attenuated toward zero).
- Overlapping clips on one track are summed. Takes are told apart by `Clip.lane` (M6b),
  which changes no sound; the take that is heard is the unmuted one. Comping over
  ranges and track alternatives come after M6b.
- Plugin slots store their sidechain source (m6c-sidechain); the negotiated bus layout
  is not document data yet.
- M5b routing (m5b-engine-buses-sends; decided by the main session under the maintainer's Cubase-reference ruling, 2026-11-15: Cubase is the reference, and
  Cubase routes a Group channel to another Group). A track outputs to the master
  or to one bus, `track.set_output {trackId, output: {busId} | null}` (null the
  master); a bus outputs to the master or to another bus, `bus.set_output {busId,
  output: {busId} | null}` (null the master); a send goes from a track to a bus.
  Each is one revision declaring only the routed track or bus; an unknown track or
  bus is `not_found`, another field `invalid_params`. Since m6c-sidechain a
  channel X feeds Y when Y is X's output bus, the target bus of one of X's sends
  (enabled or not: a disabled send stays in the graph), or the owner of a slot
  whose `sidechain` is X. No channel may feed itself, directly or through others:
  `plugin.set_sidechain`, `bus.set_output`, `track.set_output` and `send.add`
  refuse the edit with `routing_cycle` and change nothing, and `validate()`
  rejects such a document. A slot keyed by its own channel is the shortest loop
  (the key is tapped after the fader, which is after the inserts). The relation
  is computed from the document alone, whether or not the plugin has a sidechain
  port or is loaded. (Before m6c-sidechain tracks were leaves, so a loop could
  only close through bus outputs.) The graph compiles nested buses in output
  order, and PDC aligns at every bus input ("Latency model"). The alternative,
  buses that always feed the master in M5b with `routing_cycle` moved to M6c, was
  not taken.
- M5b solo and mute with buses and sends (m5b-engine-buses-sends). A solo exists
  when any track or bus is soloed. A channel X reaches Y when Y is X's output, the
  target bus of one of X's enabled sends, or reached by either. While a solo
  exists, a track or bus that is not soloed, reaches no soloed channel and is
  reached by none is solo-silenced; the master is never silenced. A track's mute
  or solo-silence silences its post-fader and its pre-fader sends (Cubase's
  default, mute pre-sends when muted). A pre-fader send is tapped after the
  inserts and before the fader, so it ignores the track's gain and pan; a
  post-fader send is tapped after the fader (gain and pan). A disabled send
  contributes nothing and stays in the graph, so enabling it is a parameter
  change, not a recompile, as long as the solo-silence set stays the same.
  Because only enabled sends make a channel reach a bus, `send.set_enabled`
  (or a `send.add` or `send.remove`) while a solo exists can change which
  channels are solo-silenced; when the set changes the edit is structural and
  recompiles, like `track.set_solo`. `send.set_pre` moves the send's tap and is
  always structural. The solo-silence set is computed from the document alone
  (offline and realtime agree): a solo exists when any track or bus has `solo`,
  a muted channel still counts for reach, and the master is never in the set.
- M6c derived gain (m6c-groups-vca; decided by Fable, delegated by the maintainer,
  under the Cubase-reference ruling of 2026-11-15). A track or bus that is a
  member of a group with a VCA ("siann-model", M6c `vca` and `group`) is heard at
  its own gain (the static value, its gain lane's value, or a write pass's
  absolute or trimmed override, each clamped to the member's own range as before)
  plus the VCA's gain in dB, added after that clamp, so the sum may pass +24 dB.
  A VCA at minus infinity silences its members. A VCA mute silences a member as
  its own mute does: a track's pre-fader and post-fader sends included. A
  post-fader send follows the VCA gain (it taps after the fader, which applies
  it); a pre-fader send does not. The VCA changes no solo-silence set. The value
  is computed from the document alone, so offline and realtime agree.
  `vca.set_gain` and `vca.set_mute` are parameter changes of the members' faders
  and of their tracks' sends (no recompile); `vca.add`, `vca.remove` and every
  `group.*` structure command recompile. `group.adjust_gain`, `group.set_mute`
  and `group.set_solo` change the members' own fields and take the path those
  fields take (a parameter set, or a recompile when the solo-silence set
  changes). Out of scope: automation lanes and gestures on a VCA, VCA solo,
  nested VCAs, linking parameters other than gain, mute and solo.
- M6c sidechain (m6c-sidechain; decided by Fable, delegated by the maintainer,
  under the Cubase-reference ruling of 2026-11-15). The key of a slot is its
  source channel's post-fader signal, stereo: what the source's fader outputs,
  so it follows the source's gain, pan, mute, VCA and solo-silence, like a
  post-fader send at unity (Cubase's output-as-side-chain). A sidechain changes
  no solo-silence set: a key route does not count for reach, so soloing the
  keyed channel silences its key unless the source is soloed too.
  `plugin.set_sidechain` is structural and recompiles. The graph gives the
  slot's PluginNode a second input port and one edge from the source's
  post-fader tap (the bus fader's output for a bus) to it. The host hands the
  key to the plugin's first input port after the main one: channel for channel,
  a mono port takes the mean of left and right, further channels and further
  ports get silence. A slot whose instance reports no channels on its sidechain
  port (`sidechainChannels()` is 0: no `sidechain` capability, or a plugin that
  refused the bus), a bypassed slot, and a slot without an instance keep the
  routing in the document and get no key port and no key edge (and so no latency
  from it): `engine::keyChannels` asks the instance for the channels, not for
  the capability flag. A monitored track's key edge is an ordinary edge and
  keeps its compensation.
- The main output (m5c-engine-io, Protocol v0 item 46) is an adjacent pair of the
  running device's outputs, `first, first + 1`, chosen per engine and kept with the
  device selection, never in the document; the default is the first two, and a pair
  the device lacks falls back to them and is reported. The master stays stereo: the
  graph renders two channels and the driver maps them to the pair, writing silence to
  every other output. The device inputs can be metered without arming a track
  (`engine.input_meters`), outside the graph.

## Modules

Dependencies point downward only. CMake target visibility and a CI check enforce it;
CI also builds and tests the core (everything except `siann-host-desktop` and the
app) with no JUCE present.

### siann-host-api (pure C++)

The interfaces the graph and the engine use to reach devices, plugins and media,
with SIANN-owned buffer views (`float* const* channels, int frames`), event lists and
capability types. It contains no implementation and depends only on `siann-time` and
`siann-midi`; the one header-only value type it holds is `host::PluginRegistry`
(m5-plugin-registry): the plugin installs keyed by `{format, path}`, each `{uid,
name, approved}`, with add and merge, approve, and resolve by `{format, uid}` with
a path hint ("siann-host"). Reading and writing the `--plugin-registry` file lives
in `native/apps/engine`, which links siann-hash's JSON. `siann-graph` depends on it; `siann-host-desktop` and
`siann-host-headless` implement it and are linked only into engine executables. The
interface definitions are listed under "siann-host". Control-only operations (scan,
editors) live in separate interfaces from the realtime `process` path.

### siann-hash (pure C++)

SHA-256, a strict I-JSON parser for hashed data, the RFC 8785 serializer and the
RFC 6962 Merkle tree with the document hash. It depends on nothing and sits below
`siann-model` and `siann-command`. It passes the same fixtures as the Node bridge
(`fixtures/jcs/`, `fixtures/hash/`).

### siann-time (pure C++)

`AudioTime`, `MusicTime`, `Position` (domain-tagged), `TempoMap`, `MeterMap`,
`Timecode`, `Grid`.

### siann-midi (pure C++)

Event types, event lists, MIDI file import/export.

### siann-model (pure C++)

The session document. Immutable values with structural sharing. M1 decision: an
in-house structure, with one copy-on-write table per entity type (a sorted vector
of `shared_ptr<const Entity>` plus the cached entity hash). An edit copies only the
pointer vector of the changed table; every unchanged entity is shared. Measured on
2026-10-21 (MSVC Release): building 500 tracks and 5,000 clips, then 100 edits with
document hashes, takes 0.16 s in total, so the M1 kill criterion is not triggered.
immer (BSL-1.0) remains the fallback if larger sessions need sub-linear edits.

```text
SessionDocument
 |- id: SessionId          (the revision ID lives in the revision envelope, not here)
 |- sampleRate (invariant)
 |- tracks, buses, auxInputs, vcas, groups, ioPorts
 |- tempoMap, meterMap
 |- locators (singleton entity; punch reuses it in M5b, m5b-engine-punch-count-in)
 |- master (singleton entity, M5b; gain, M6c mute and inserts; present only
 |         while its gain is not 0 dB, it is muted or it has inserts)
 |- markers (table of marker entities, M5b; omitted while empty)
 |- automationLanes (table of automation_lane entities, M6a; omitted while empty)
 |- midiClips (table of midi_clip entities, M6b; omitted while empty)
 |- vcas, groups (tables of vca and group entities, M6c; each omitted while empty)
 `- media: MediaPool (MediaSource by MediaId, content hash)

Track
 |- id: TrackId (stable, never reused); name (display only)
 |- kind: audio | instrument (M6b) | midi | aux | folder (later)
 |- channelLayout
 |- playlists (track alternatives; after M6b. Take lanes are Clip.lane, M6b)
 |- inserts: PluginSlot[]; sends: Send[]
 |- input, output: RouteTarget; midiInput {port, channel} (instrument, M6b)
 `- fader: gain, pan (PanLaw), mute, solo, solo-safe, phase, trim
    (its automation lanes are automation_lane entities that name it, below)

Clip            id, source MediaId, position (Position), sourceStart, length,
                gain, fades, muted, lane (0 to 255, omitted while 0; M6b)
MidiClip        id, track, position (MusicTime), length, events [tick, status,
                data1, data2], lane, muted (M6b)
PluginSlot      id, descriptor (format, uid), stateBlob (BlobId), bypass,
                sidechain (the one track or bus that keys it; M6c). The
                negotiated bus layout is not stored: the host negotiates it
                at load
Bus             id, name, fader (gain, pan, mute, solo), inserts, output (a bus
                or the master)
Send            id, source track, target bus, level, pre/post, enabled (send pan
                is not in M5b)
AutomationLane  id, target {ref, param}, read, points [{position, value}]
                (M6a; write modes are state of a pass, not of the lane)
Vca             id, name, gain, mute (M6c; no audio path, pan, solo or inserts)
Group           id, name, members [track or bus refs], vcaId? (M6c; a link group
                with at most one VCA)
```

Rules:

- Every entity has a stable ID and a per-entity content hash. The document hash is a
  Merkle root over entity hashes (exact encoding in "Canonical JSON and hashes"), so
  a revision only re-serializes changed entities.
- IDs are ASCII `[A-Za-z0-9_-]`, 1 to 64 characters, so every sort order agrees.
  Entity types are `[a-z][a-z0-9_]*`, at most 32 characters (for example `track`,
  `plugin_slot`).
- Ordered collections (track order, insert order, send order) are lists of IDs inside
  the parent entity, so order is part of the parent's hash.
- Commands address IDs only. Name lookup is a dry-run helper and fails on ambiguity.
- Loop range, punch range and solo-safe are document data. Playhead and transport
  state are engine state.
- Plugin state lives in the blob store; the document holds only the blob hash.
- M4 `plugin_slot` (m4-plugin-node; decided by Fable, delegated by the maintainer, 2026-11-08):
  `{id, trackId, format, uid, name, path, stateBlob, bypass}`. `path` is an
  install hint and is not part of `uid`; `stateBlob` is `"sha256:<hex>"` or
  null; `sidechain` arrives with m6c-sidechain (below); `busLayout` is not
  stored. `Track` gains
  `inserts`, the ordered slot ids (part of the track's hash). Commands:
  `plugin.insert {trackId, index, slotId, descriptor, stateBlob}` (`index` clamps
  to the end; `already_exists` on a used id), `plugin.remove {slotId}`,
  `plugin.set_bypass {slotId, bypass}`; `track.remove` declares its slots as
  cascades (and, since M6c, the group it leaves; m6c-groups-vca, M6c `vca` and
  `group` below). M5b (m5b-engine-buses-sends): a slot carries exactly one of
  `trackId` or `busId` (`busId` is omitted on a track's slot, so every existing
  slot hash holds, and `trackId` on a bus's slot; both or neither is
  `invalid_field`), `plugin.insert` takes
  exactly one of `trackId` or `busId` (`invalid_params` otherwise),
  `plugin.remove` and `plugin.set_bypass` are unchanged, and `bus.remove`
  declares the bus's slots as cascades. The job behind it follows:
  `plugin.instantiate` takes exactly one of `trackId` or `busId`
  (`invalid_params` otherwise, `not_found` for an unknown one), instantiates a
  bus's plugin with two channels and completes with a `plugin.insert` carrying
  the same field; an `engine.status` `plugins[]` row carries `busId` in place
  of `trackId` for a bus's slot. M6c (m6c-engine-master-channel): a slot carries
  exactly one of `trackId`, `busId` or `master: true`; `master` is omitted
  unless true, so every track and bus slot keeps its JSON and hash, and
  `master: false` or two owners is `invalid_field`. A master slot is listed in
  `master.inserts` and the reverse (`insert_mismatch`). `plugin.insert {master:
  true, index, slotId, descriptor, stateBlob}` declares `{master:master,
  plugin_slot:<id>}`, and `plugin.remove` of a master slot declares the same
  pair; `plugin.insert` with two owners or `master: false` is `invalid_params`.
  `plugin.instantiate {master: true, ...}` instantiates with two channels and
  completes with that `plugin.insert`; `plugin.set_bypass` and the editor
  methods address the slot by `slotId` unchanged, and the registry and approval
  rules are the same. An `engine.status` `plugins[]` row carries `master: true`
  in place of `trackId` or `busId` for a master slot. Validation checks the hash's form only: a blob absent from `blobs/` at
  instantiation loads the plugin with its default state and reports it `running`
  with `error {code: "state_missing"}`; rebuilding the document never needs the
  blob or the plugin. `inserts` is omitted from the track's JSON when it is
  empty, and the document's `pluginSlots` table when it has no slot, so every
  M1 to M3 document, checkpoint and fixture keeps its entity and document hashes
  (`Session::open` checks the checkpoint document's hash against the revision
  envelope and would otherwise reject every existing session). The xrun and
  per-instance timer tests of m4-plugin-node use `siann_test_plugin`'s
  `holdProcessBlock` (each block stays in flight 20 ms, longer than a 256-frame
  period at 48 kHz) until `siann_hostile_plugin` lands (m4-hostile-plugin).
- M5b `Track.input` (m5b-engine-record): the track's input, an `IoPort` of
  "Channels and I/O", `{port, channels}`: `port` the first device input channel
  (0-based, a non-negative integer) and `channels` 1 or 2. Absent until set and
  omitted from the track's JSON while absent, so every earlier document, checkpoint
  and fixture keeps its hashes. `track.set_input {trackId, input: {port, channels} |
  null}` sets or clears it as one revision declaring `track:<id>` only; a negative
  `port`, `channels` other than 1 or 2, or another field is `invalid_params`, an
  unknown track `not_found`. The document never names a device: the port indexes
  the input the engine has open, so a session records on another machine's
  interface unchanged.
- M5b `Track.monitor` (m5b-engine-monitoring): `"off"`, `"auto"` or `"input"`
  ("Recording"). Off by default and omitted from the track's JSON while off, so
  every earlier document, checkpoint and fixture keeps its hashes; another value
  is rejected when a document is read. `track.set_monitor {trackId, monitor}` sets
  it as one revision declaring `track:<id>` only; another value, a missing or an
  extra field is `invalid_params`, an unknown track `not_found`.
- M5 `locators` (m5-ui-engine-loop-click; singleton entity, gate
  locators-entity-shape resolved 2026-11-13): `{id: "locators", left, right}`,
  audio-domain frames as decimal strings, `0 <= left < right <=
  kMaxPositionMagnitude` (`invalid_locators`). Absent until first set; the
  document holds at most one. Command `session.set_locators {left, right}`
  declares exactly `{locators:locators}`; undo of the first set removes the
  entity. The punch range of M5b (m5b-engine-punch-count-in) reuses it; no second
  range is defined.
- The document format is `siann.session_document.v2` (m5-ui-engine-loop-click):
  v2 may hold `locators`. A v1 document is read through a migration that adds
  nothing, so it has no locators and keeps its entity and document hashes (the
  schemaVersion string is not hashed); a v1 document that carries `locators` is
  rejected. The engine wrote v2 until v3, v4 from m5b-engine-markers and writes v5 since m6a-lanes
  (the version rule and the format bullet after the bus and send bullet). `locators` is omitted from the document
  JSON when absent. A migration that inserted a default locators entity is
  impossible: `Session::open` checks every replayed revision and the checkpoint
  against the recorded document hashes, so an added entity would reject every
  existing bundle. A v1 bundle therefore opens, reports no locators (null), and is
  written as v2 at its next checkpoint.
- M5b media `name` (m5b-engine-project-media, UI redesign UR-2 and the media half
  of E-4): the media entity may carry `name`, a display name (the imported file's
  base name), a string of 1 to 255 UTF-8 bytes; an empty string, a longer one or a
  non-string is rejected when the entity or a command is read (`invalid_field` in
  the model, `invalid_params` in a command). It is omitted from the entity's JSON
  when absent, as `inserts` is (M4), so the schema stays `siann.entity.media.v1`,
  the document stays `siann.session_document.v2`, and every existing bundle,
  checkpoint and fixture keeps its entity and document hashes. Commands:
  `media.add` takes an optional `name`; `media.rename {mediaId, name}` sets it, or
  removes the field with `name: null` (the entity then hashes as it did before it
  had a name). `media.rename` declares exactly `{media:<id>}`, is one revision and
  undoable; an unknown id is `not_found`.
- M5b `Track.notes` (m5b-engine-track-notes, UI redesign UR-17): the track may
  carry `notes`, plain text of 1 to 16,384 UTF-8 bytes (`kMaxTrackNotesBytes`,
  well-formed per RFC 3629: no overlong form, no surrogate, nothing above
  U+10FFFF). It is stored byte for byte, with no normalisation. Notes are text, not
  a name, so they follow the rule of a plan's intent rather than the names rule
  below: tab, LF and CR are allowed, and any other control character (C0, DEL,
  C1) or display-unsafe character (the bidi formatting characters and U+2028,
  U+2029; `siann/model/display_text.hpp`, `textFault(notes, "\t\n\r")`) is
  refused (decided 2026-11-17: the Notepad and a plan's preview show the text,
  and a stored RLO would reorder what the user reads). The renderer shows them in
  their own text area and never quotes them in a sentence: a plan step that sets
  notes is described by its track's name. It is omitted from the track's JSON while
  absent, as `input` is, so the schema stays `siann.entity.track.v1`, the document
  format does not change, and every existing bundle, checkpoint and
  fixture keeps its entity and document hashes. Reading a track whose `notes` is
  empty, longer than 16,384 bytes, malformed or not a string is `invalid_field`;
  `validate()` reports stored notes outside the rule (a refused character
  included) as `invalid_notes`, so opening such a document is `invalid_document`.
  Notes are not sound: a notes edit during playback compiles no graph and sets no
  parameter (`onlyFaderChanges` treats it like a fader change). Command
  `track.set_notes {trackId, notes}` declares exactly `{track:<id>}`, is one
  revision and undoable. Two interpretations pinned here (2026-11-15): `notes: ""`
  removes the field, so the track hashes as it did before it had notes (the media
  name removes with `null`, but an emptied text area is the Notepad's natural
  clear, and `""` is not a value the field can store); and the codes split by
  what is wrong: a string longer than 16,384 bytes, with a refused character, or
  not well-formed UTF-8 (which only a `json::Value` built in code can carry: the
  JSON parser refuses a lone surrogate escape and malformed bytes) is
  `invalid_notes`, while a non-string `notes` (`null` included), a missing
  `notes` or `trackId`, or another field is `invalid_params`. An unknown track is
  `not_found`.
- Names (follow-up to #123, the plan metadata rule applied to the document): every
  name the document stores, the session's (`root.name`), a track's, a bus's, a
  media's, a plugin slot's and a marker's (from m5b-engine-markers), is well-formed UTF-8
  without a control character (U+0000 to U+001F, U+007F to U+009F) and without a
  display-unsafe character: the bidi formatting characters U+061C, U+200E, U+200F,
  U+202A to U+202E and U+2066 to U+2069, and U+2028 and U+2029. An RLO or an
  isolate in a track name would otherwise reorder the plan step, stale reason or
  diff row it is shown in (Trojan Source). The rule is
  `siann/model/display_text.hpp`, shared with the plan checks. A name a client
  supplies is refused with `invalid_name`: `track.add`, `track.rename`, `bus.add`,
  `bus.rename`, `media.add`, `media.rename`, `marker.add`, `marker.rename`,
  `session.rename`, `plugin.insert`'s
  `descriptor.name` and `session.create`'s `name`; nothing is applied. A name the
  engine derives is stripped of those characters, never refused: a media's from
  its file name (`media.import`; `"audio"` when nothing is left), the session's
  from its folder name (`session.create` without `name`; `"Untitled"`), a slot's
  from the descriptor the plugin reports (`plugin.instantiate`). `validate()`
  reports a stored unsafe name as `invalid_name`, so a document that holds one is
  refused on open (`invalid_document`, `"invalid_name: ..."`), not repaired:
  stripping would change the entity and document hashes the journal and the
  checkpoint are checked against. No earlier engine wrote such a name through the
  UI, and JSON text cannot carry malformed UTF-8. The renderer isolates each name
  it interpolates into a sentence (U+2068 ... U+2069) as a second line, and the
  bridge (`src/workflows/display-name.js`) refuses the same set in an import-pack
  manifest's session, track and region names and strips it from the names the
  DAW-pack intake derives from file names.
- M5b clip fades (m5b-engine-clip-fades, UI redesign UR-6, the fade half of
  E-9; decided by the main session under the maintainer's delegation, 2026-11-15):
  a clip may carry `fadeIn` and `fadeOut`, each `{length, curve}`: `length` in
  media frames as a canonical decimal string, at least 1; `curve` `"linear"` or
  `"equal_power"`; no other field. A side whose length is 0 has no fade and is
  omitted from the clip's JSON (a fade object with `length: "0"`, a negative or
  non-string length or an unknown curve is `invalid_field`, an extra field
  `unknown_field`, when the entity is read), so the schema stays `siann.entity.clip.v1`, the document
  stays `siann.session_document.v2`, and every existing bundle, checkpoint and
  fixture keeps its hashes. `validate()` reports `invalid_fade` when a length is
  negative or `fadeIn.length + fadeOut.length > length` (the two may meet, not
  overlap). Command `clip.set_fade {clipId, fadeIn?, fadeOut?}` takes at least
  one side, each `{length, curve}` with `length >= 0` (`"0"` removes that side;
  the curve is still checked); an omitted side is unchanged; a missing side,
  bad curve, bad length form or extra field is `invalid_params`, an over-long
  fade `invalid_fade`, an unknown clip `not_found`. It declares exactly
  `{clip:<id>}` and is one undoable revision; removing both sides gives the clip
  its pre-fade hash. `clip.trim` keeps the fades when they fit the new length
  `L`; otherwise, in the same revision, `fadeIn.length` becomes `min(fadeIn, L)`
  and `fadeOut.length` `min(fadeOut, L - fadeIn')` (the fade in keeps its length
  first, the fade out takes what is left), and a side shortened to 0 is removed.
  `clip.place` takes no fade fields, so a new clip has none; the app's
  compositions that copy or cut a clip (UI redesign 3.2: split is `clip.trim`
  plus `clip.place`, duplicate, Ctrl+D and the Alt-drag copy are `clip.place`)
  carry the fades by appending `clip.set_fade` to the same `command.execute`
  list, so the edit stays one revision and one undo. Split: the left piece keeps
  its fade in (the trim's rule shortens it to the piece) and loses its fade out
  (`fadeOut.length "0"`, after the trim); the right piece gets the original fade
  out, shortened to `min(fadeOut, its length)`, and no fade in. A copy gets both
  sides unchanged (same length, so they fit). A clip without fades gets no
  `clip.set_fade`. Owned by this feature (`app/src/renderer/timeline/edit-commands.ts`,
  unit test `edit-commands`), because `features.clipFades` lets an agent or a plan
  set a fade before m5b-ui-fades draws one.
  Crossfades (the rest of E-9) are not part of it; `clip.set_mute`, the mute
  half of E-9, is m6a-engine-clip-mute (next bullet).
- M6a clip mute (m6a-engine-clip-mute, the mute half of E-9; decided by Fable,
  delegated by the maintainer, 2026-11-18, UI redesign 10.11): a clip may carry
  `muted`, a boolean written only as `true` and omitted while false, so a clip
  that is not muted keeps its JSON and hash. When the entity is read, `muted:
  false` or a value that is not a boolean is `invalid_field` (one encoding per
  state, as a fade of length `"0"`). The schema stays `siann.entity.clip.v1` and
  clip mute adds no document format (the version rule below: an optional
  field omitted at its default does not move the version; the engine writes
  the current format, `siann.session_document.v7` since m6c-groups-vca), and any
  document version may carry it, as `fadeIn` and `fadeOut`. Command
  `clip.set_mute {clipId, muted}`: `muted` is a required boolean (missing, not a
  boolean, or an extra field: `invalid_params`), an unknown clip `not_found`; it
  declares exactly `{clip:<id>}` and is one undoable revision, and unmuting gives
  the clip its pre-mute hash. Setting the value the clip already has is what
  `clip.set_gain` with the same gain is: a revision whose document, and so whose
  hash, is unchanged, declaring the clip. A muted clip is silent in realtime
  playback and in an offline render ("siann-graph and siann-engine", clip mute)
  and still counts for `documentEnd`. `clip.place` takes no `muted`, so the app's
  compositions that copy or cut a clip (split, duplicate, Ctrl+D, the Alt-drag
  copy, paste and repeat) append `clip.set_mute {muted: true}` for a muted source
  to the same `command.execute` list, after any `clip.set_fade`, only when the
  source is muted: the right piece of a split and every copy are muted as the
  source; the left piece of a split keeps its own flag. Owned by this feature
  (`app/src/renderer/timeline/edit-commands.ts`, unit test `edit-commands`);
  drawing a muted clip and the mute tool are m6a-ui-tools'.
- M6b take lanes (m6b-clip-lane; decided by Fable, delegated by the maintainer,
  2026-12-20): a clip may carry `lane`, an integer from 0 to 255 written as a JSON
  number and omitted while 0, so a clip on lane 0 keeps its JSON and hash. When the
  entity is read, `lane: 0`, a number outside 1 to 255, a fraction or a value that
  is not a number is `invalid_field` (one encoding per state, as `muted: false`).
  The schema stays `siann.entity.clip.v1` and take lanes add no document format (the
  version rule below): any document version may carry the field. `clip.place` takes
  an optional `lane` (0 to 255; absent or 0 is lane 0). Command `clip.set_lane
  {clipId, lane}`: a missing `lane`, one that is not an integer from 0 to 255, or an
  extra field is `invalid_params`, an unknown clip `not_found`; it declares exactly
  `{clip:<id>}` and is one undoable revision, and lane 0 gives the clip its earlier
  hash back. Setting the lane the clip already has is a revision whose document is
  unchanged, as for `clip.set_mute`. Every other clip command keeps the lane,
  `clip.move` to another track included: a lane is a number on the clip, not an
  entity of the track, so no command creates or removes one, lanes may be sparse and
  clips on one lane may overlap. A lane changes no sound ("siann-graph and
  siann-engine", take lanes): overlapping clips are summed whatever their lanes, and
  the take that is heard is the unmuted clip. The app's compositions that copy or
  cut a clip (split, duplicate, the Alt-drag copy, paste and repeat, and the range
  operations) pass the source's lane on `clip.place` when it is not 0, so the right
  piece of a split and every copy stay on the source's lane. Owned by this feature
  (`app/src/renderer/timeline/edit-commands.ts` and `range-commands.ts`, unit tests
  `edit-commands` and `range-commands`); drawing lanes is a UI feature's.
- M5b `master` (m5b-engine-master, UI redesign E-11; singleton entity; decided by
  the main session under the maintainer's delegation (Fable rule), 2026-11-15):
  `{schema: "siann.entity.master.v1", id: "master", gainMilliDb}`, ref
  `master:master`. `gainMilliDb` has the track entity's range and error
  (`-144000..24000`, `-2147483648` minus infinity; `invalid_gain`); the UI caps
  its fader at +6 dB on its own (m5b-ui-inserts-master). The entity exists only
  while the gain is not 0 dB: the document holds at most one, a document that
  carries it with `gainMilliDb: 0` is rejected, it is omitted from the document
  JSON when absent, and every existing bundle, checkpoint and fixture keeps its
  entity and document hashes. In M5b the master held a gain only (E-11); M6c
  (m6c-engine-master-channel, next paragraph) adds its mute and inserts. Command `master.set_gain {gainMilliDb}` declares exactly
  `{master:master}`, is one revision and undoable; `master.set_gain 0` removes
  the entity, so the document hashes as it did before the first set, and
  `plan.preview` shows `before: null` (or `after: null`) for the 0 dB side. The
  document stayed `siann.session_document.v2`; m5b-engine-buses-sends raised it
  to v3 and m5b-engine-markers raises it to v4 (the version rule after the bus
  and send bullet). Why an entity and not a `masterGainMilliDb` field on the root: the root
  is `root:root`, which `session.rename` and `session.set_tempo` declare, so every
  master fader move would make rename and tempo plans stale and the reverse; the
  gesture target `{ref: "master:master", param: "gain"}` fits the leases unchanged;
  the playback engine's entity diff picks a parameter set rather than a recompile
  without a field-level root comparison; the master will grow mute and inserts;
  and `locators` (E-1) set the precedent.
  M6c (m6c-engine-master-channel; decided by Fable, delegated by the maintainer,
  2026-11-18, UI redesign 10.11): the entity is `{schema:
  "siann.entity.master.v1", id: "master", gainMilliDb, mute?, inserts?}`.
  `mute` is written only as `true` and omitted while false; `inserts`, the
  ordered ids of the master's plugin slots, is omitted while empty (`mute:
  false`, an empty `inserts` or a value of the wrong kind is `invalid_field`, one
  encoding per state). The entity exists while the gain is not 0 dB, or it is
  muted, or it has inserts; a stored master with all three at their defaults is
  `invalid_master`, and `gainMilliDb` stays required and may be 0 when `mute` or
  `inserts` is present. `master.set_gain 0`, `master.set_mute false` and
  `plugin.remove` of the last master slot each remove the entity when the rest
  is at its default, so the document hashes as it did before; `master.set_gain`
  keeps the mute and the inserts. Command `master.set_mute {muted}`: `muted` is
  a required boolean (missing, not a boolean, or an extra field:
  `invalid_params`); it declares exactly `{master:master}`, is one undoable
  revision usable as a plan step, and setting the value the master already has
  is a revision whose document is unchanged. There is no automation lane on the
  master mute; a `plugin_slot:<id>` lane works on a master slot as on any slot.
  The entity schema stays `siann.entity.master.v1` and the feature adds no
  document format (the version rule: optional fields of an existing
  entity type omitted at their defaults; the engine writes the current format,
  v7 since m6c-groups-vca). `engine.capabilities` reports
  `features.masterMute` and `features.masterInserts`, both true like
  `features.buses`; `features.plugins` still says whether a plugin host exists.
- M6c sidechain (m6c-sidechain; decided by Fable, delegated by the maintainer,
  under the Cubase-reference ruling of 2026-11-15). A `plugin_slot` gains
  `sidechain`, `{trackId}` or `{busId}`, the one channel whose signal keys the
  slot; omitted when none, so every existing slot keeps its JSON and hash and the
  document format stays v7 (the version rule: an optional field of an existing
  entity type). A `sidechain` with both keys, neither, another key, a value of
  the wrong kind or an empty id is `invalid_field`. Command `plugin.set_sidechain
  {slotId, source: {trackId} | {busId} | null}`: one revision declaring only the
  slot, undoable, usable as a plan step; an unknown slot, track or bus is
  `not_found` (an empty id too, as a track or a bus of the kind the source named);
  a missing, mistyped or extra field, or a source naming both or neither,
  `invalid_params`; a source that would close a loop `routing_cycle`, nothing
  changed. The slot may belong to a track, a bus or the master; the master is
  never a source. `track.remove` and `bus.remove` clear `sidechain` on every
  slot keyed by the removed channel and declare those slots as cascades
  (`plugin_slot` is already in both `command.list` cascades); `plugin.remove`
  needs nothing. `validate()` rejects a `sidechain` naming an unknown track or
  bus (`unknown_track` or `unknown_bus`, as for a send) and a routing loop
  (`routing_cycle`, "Channels and I/O"); a source that names both channels or
  neither is `invalid_sidechain`, which only a document built in memory can
  hold, since the reader refuses both shapes. `engine.capabilities` lists
  `features.sidechain: true` and `plugin.set_sidechain` in `commands`; no
  protocol method or MCP tool is added (MCP reaches it through `execute`); an
  `engine.status` `plugins[]` row carries the slot's `sidechain` when set. Out
  of scope in M6c: a pre-fader key tap, a key level, several sources on one
  slot, the slot's stored `busLayout` (the host keeps negotiating it at load),
  and any UI. The feature's manifest entry (`.claude/milestones/M6c.json`) went
  from one acceptance item, "Sidechain inputs from the document line up with the
  main input (null test)", to four, and from one spec section to five: the first
  item is the original with its test layers named, the other three add the
  command, the port mapping and the protocol surface, so the list is stricter
  and includes the original. Acceptance expanded by the implementing branch,
  accepted by Fable, delegated by the maintainer, 2026-12-28.
- M5b `bus` and `send` (m5b-engine-buses-sends, UR-10; shapes from its plan
  phase, 2026-11-15; routing decided by the main session under the maintainer's Cubase-reference ruling, 2026-11-15, "Channels and I/O"): `bus` is
  `{schema: "siann.entity.bus.v1", id, name, channels: 2, gainMilliDb, pan, mute,
  solo, inserts?, output?}`, ref `bus:<id>`; `gainMilliDb` and `pan` have the
  track's ranges and errors (`invalid_gain`, `invalid_pan`), `inserts` is its
  ordered slot ids (omitted when empty), `output` is `{busId}` (omitted while
  the bus feeds the master). The order of buses is `root.busOrder`, omitted when
  empty so every existing root hash holds. `send` is `{schema:
  "siann.entity.send.v1", id, trackId, busId, levelMilliDb, pre, enabled}`, ref
  `send:<id>`; `levelMilliDb` has the track gain's range (`invalid_gain`),
  `pre` and `enabled` are booleans; send pan is not in M5b. A track gains
  `sends`, its ordered send ids (omitted when empty), and `output` `{busId}`
  (omitted while the track feeds the master). Commands: `bus.add`, `bus.remove`,
  `bus.rename`, `bus.set_gain`, `bus.set_pan`, `bus.set_mute`, `bus.set_solo`,
  `bus.set_output`, `send.add`, `send.remove`, `send.set_level`,
  `send.set_pre`, `send.set_enabled`, `track.set_output`; each is one revision.
  Their parameters (any other field is `invalid_params`, an unknown track, bus
  or send `not_found`, a used id `already_exists`):
  `bus.add {busId, name, index?}` (a bus at 0 dB, centre, unmuted, unsoloed,
  feeding the master; `index` into `busOrder`, default the end, out of range
  `invalid_params`; declares `root` and the bus),
  `bus.remove {busId}`, `bus.rename {busId, name}`,
  `bus.set_gain {busId, gainMilliDb}`, `bus.set_pan {busId, pan}`,
  `bus.set_mute {busId, mute}`, `bus.set_solo {busId, solo}`,
  `bus.set_output {busId, output: {busId} | null}`,
  `send.add {sendId, trackId, busId, levelMilliDb?, pre?, enabled?, index?}`
  (defaults 0 dB, post-fader, enabled; `index` into the track's `sends`, default
  the end, out of range `invalid_params`; declares the send and the track),
  `send.remove {sendId}` (declares the send and its track),
  `send.set_level {sendId, levelMilliDb}`, `send.set_pre {sendId, pre}`,
  `send.set_enabled {sendId, enabled}` (each declares the send only) and
  `track.set_output {trackId, output: {busId} | null}`. The bus edits declare
  the bus only.
  `bus.remove` removes the bus's sends and slots, routes the tracks and buses
  that output to it to the master in the same revision, and declares all of them
  as cascades; `track.remove` cascades the track's sends. Since M6c
  (m6c-groups-vca) `track.remove` and `bus.remove` also drop the removed channel
  from its group's `members` and declare that group (`group` in both
  `command.list` cascades). `validate()` rejects a
  send or an output naming an unknown track or bus, a duplicate id in
  `Track.sends` or `root.busOrder`, a `busOrder` that differs from the bus
  table, and a routing loop (`routing_cycle`): a cyclic bus output chain and,
  since m6c-sidechain, any loop of the feeds relation that a key edge closes,
  through tracks as well as buses ("Channels and I/O").
- Document version rule (from m5b-engine-buses-sends and m5b-engine-markers,
  which both add entity types in wave 3): each feature that adds an entity type
  raises `siann.session_document` by one from origin/main when it lands (v3, then
  v4); every earlier version is read through a migration that adds nothing, and a
  document of an earlier version that carries a later version's entity type or
  field is rejected. The second of two parallel features renumbers on rebase:
  m5b-engine-buses-sends landed first with v3, so m5b-engine-markers takes v4, and
  neither claims a number without checking origin/main. An optional field of an
  existing entity type that is omitted at its default (the clip fades, a track's
  notes, a clip's `muted` or `lane`, the master's `mute` and `inserts` and a
  slot's `master`, m6c-engine-master-channel) does not raise the version: every earlier document
  reads as before, and any version may carry the field. One limit: a slot's
  owner other than a track is read in v3 and later only. A v1 or v2 slot is a
  track's and needs `trackId`, so a slot with `master: true` there is refused
  when the document is read (`missing_field` for the `trackId`), as one with
  `busId` is; the master's own `mute` reads in every version that has the
  master (v2 and later), and its `inserts` then name v3 slots. No writer
  produces a v1 or v2 document. m6b-midi-model adds the
  entity type `midi_clip`, so it takes v6, and the track kind `instrument` and
  `Track.midiInput`, which mean nothing without it, are v6's too. The three wave-1
  features of M6c (m6c-groups-vca, m6c-sidechain, m6c-engine-master-channel) run
  in parallel, and each that changes the format takes the next free version at
  landing: the first to merge takes v7, a later one rebases onto it, takes v8 and
  regenerates its fixtures. m6c-groups-vca adds the entity types `vca` and
  `group` and, written against v6, claims v7. m6c-sidechain adds only the
  optional `plugin_slot.sidechain` and takes no version: v7 stays current, and a
  document of any version may carry the field (a `busId` source needs a bus, so
  v3 or later in practice).
- M5b `marker` (m5b-engine-markers, UI redesign E-8 / UR-9): a marker is a
  document entity of its own, `{schema: "siann.entity.marker.v1", id, number,
  name, position, length?}`, ref `marker:<id>`, with its own Merkle leaf. `id` is
  a normal entity id supplied by the client as `markerId`; `number` is an integer
  `1..9999`; `name` is a string of 0 to 255 UTF-8 bytes (always present, may be
  empty), longer is `invalid_marker`, and what it may hold is the Names rule
  above (`invalid_name` from `marker.add` and `marker.rename`, and as a validate
  issue); `position` is audio-domain frames as a decimal string, `0 <= position
  <= kMaxPositionMagnitude`; `length` is a decimal string, present only on a
  cycle marker, `1 <= length` and `position + length <= kMaxPositionMagnitude`,
  never written as `"0"` (`invalid_marker` otherwise). A marker without `length`
  is a position marker. Numbers are unique among position markers and,
  separately, among cycle markers (`marker_number_taken`, from a command and as a
  validate issue of the document), so a position marker 1 and a cycle marker 1
  coexist. The document's `markers` table is sorted by id and omitted from the
  JSON while empty, so a document without markers keeps its hash. Commands, each
  one revision declaring exactly `{marker:<id>}` and undoable:
  `marker.add {markerId, position, length?, name?, number?}` (`already_exists` on
  a used id; an omitted `name` is `""`; an omitted `number` is the lowest free
  number `>= 1` of its kind in the document the command is applied to),
  `marker.move {markerId, position, length?}` (`length` only on a cycle marker,
  to resize it; the kind never changes, so `length` on a position marker is
  `invalid_params`; number and name are kept), `marker.rename {markerId, name}`
  and `marker.remove {markerId}`; an unknown id is `not_found`, any other field
  `invalid_params`. Markers are not part of any graph: a marker revision during
  playback recompiles nothing. Why entities and not a list on the root: the root
  is `root:root`, which `session.rename` and `session.set_tempo` declare, so
  markers on the root would make every marker edit stale those plans and the
  reverse (the reason the master is an entity too). Consequences: a proposal
  branch whose `marker.add` left the number out conflicts at merge when main took
  that number meanwhile (the replay assigns another number, so the entity differs
  from the branch tip), a plain plan whose `marker.add` left the number out is
  `plan_stale` on that marker (`modified`) at validate, approve and apply when
  main took the number it previewed (the staleness check's replay of the steps;
  it applies again once the number is free), and a rollback that would restore a marker whose number
  is taken is `rollback_conflict` naming the marker that holds the number.
- The document format is `siann.session_document.v4` from m5b-engine-markers: v4
  may hold `markers`. v1, v2 and v3 are read through migrations that add nothing
  (schemaVersion is not hashed, so every entity and document hash is kept); a v1,
  v2 or v3 document that carries `markers` is rejected (`unknown_field`). The
  engine always writes v4, and a v1, v2 or v3 bundle is rewritten as v4 at its
  next checkpoint while its journal records stay as written.
- M6a `automation_lane` (m6a-lanes; decided by Fable, delegated by the
  maintainer, 2026-12-05): a lane is a document entity of its own,
  `{schema: "siann.entity.automation_lane.v1", id, target: {ref, param}, read?,
  points: [{position, value}]}`, ref `automation_lane:<id>`, with its own Merkle
  leaf. `target.ref` is `track:<id>`, `bus:<id>`, `send:<id>` or
  `master:master`; `param` is `gain` or `pan` on a track or a bus, `gain` on the
  master and `level` on a send (the gesture targets of "Gestures"); any other
  pair is `invalid_params` from a command and `invalid_lane_target` as an issue of
  a document that holds it, and a ref naming no entity is `unknown_target`
  (the master always exists as a target, entity or not). `position` is
  audio-domain frames as a decimal string, `0 <= position <=
  kMaxPositionMagnitude`, strictly increasing within a lane; `value` is an
  integer in the target's own unit: milli-dB in the Gain range with `INT32_MIN`
  for minus infinity for `gain` and `level`, `-10000..10000` for `pan`, so no
  non-integer number enters the hash (`invalid_lane_points` otherwise). At most
  65,536 points per lane (`too_many_points`); a lane may have none. `read` is
  true by default and omitted from the JSON while true. At most one lane per
  target (`lane_target_taken`, reported on the later lane in id order). The
  `automationLanes` table is sorted by id and omitted from the JSON while empty,
  so a document without lanes keeps its hash. Why entities and not
  `Track.automation`: a point edit must not stale every plan that declares
  `track:<id>` (the reason the markers and the master are entities), and buses,
  sends and the master carry lanes too. Why `read` and not a mode: Write, Touch,
  Latch and Trim are state of a pass (m6a-write-passes), not of the lane.
  Commands, each one revision declaring exactly `{automation_lane:<id>}`,
  undoable, usable as a plan step with a preview and listed by `command.list`:
  `automation.add_lane {laneId, target: {ref, param}, points?, read?}`
  (`already_exists` on a used id, `not_found` for a target entity that does not
  exist, `lane_target_taken`, `too_many_points`; an omitted `points` is none),
  `automation.remove_lane {laneId}`, `automation.set_points {laneId, points}`
  (replaces the whole list) and `automation.set_read {laneId, read}`; an unknown
  lane is `not_found`, a missing, mistyped or extra field `invalid_params`, and
  a point out of range or out of order `invalid_lane_points`. `track.remove`,
  `bus.remove` and `send.remove` (and the removes that cascade to sends:
  `track.remove` and `bus.remove` remove their sends) declare and remove the
  lanes on what they remove as cascades (`automation_lane` in their
  `command.list` cascades). `engine.capabilities` lists
  `features.automationLanes: true`. No protocol method is added: the commands go
  through `command.execute` and plans, and the MCP adapter reaches them through
  its execute tool. A `plugin_slot:<id>` target, with `param` the instance's
  parameter id string and values 0 to 1,000,000 (the normalized value in
  millionths), arrived with m6a-precision ("Automation", "Precision contract",
  M6a amendments 1); `plugin.remove` cascades to the lanes on its slot, and
  `track.remove` and `bus.remove` to those on the slots they remove. Out of
  scope here: write passes and
  the touch override of a reading lane (m6a-write-passes), the track-level
  R/W state and every UI (m6a-ui-automation), and lane methods beyond the
  commands.
- M6a `automation.write_pass` (m6a-write-passes; decided by Fable, delegated by the maintainer, 2026-12-05):
  `automation.write_pass {laneId, target: {ref, param}, start, end, points:
  [{position, value}], mode, trim?}` replaces one range of a lane with the
  points of a pass. One revision declaring exactly `{automation_lane:<laneId>}`
  (never the target's entity, so a pass stales no plan that declares
  `track:<id>`), undoable, usable as a plan step with a preview and listed by
  `command.list`. `start` and `end` are audio-domain frames as decimal
  strings, `0 <= start <= end <= kMaxPositionMagnitude`; `points` are in the
  lane's own format (decimal-string positions, integer values in the target's
  unit, `INT32_MIN` for minus infinity; no domain object, no curve field: the
  segments are linear), at least one, strictly increasing, each inside
  `[start, end]`, and already thinned, hold points included; the command adds
  none. A range or a point that breaks this is
  `invalid_lane_points`. `mode` is `write`, `touch` or `latch`, and `trim`
  a boolean omitted while false and true only with `touch` or `latch`; they
  record what kind of pass it was and change nothing in the document (the
  points are absolute values in every mode). A missing, mistyped or extra
  field is `invalid_params`.
  The lane. `laneId` is always given; the command never chooses an id. If a
  lane with that id exists, its target must be `target` (`already_exists`
  otherwise: the id belongs to a lane on another target). If none exists, the
  command creates it on `target` under `automation.add_lane`'s rules: a pair
  the lanes do not take is `invalid_params`, a target entity that does not
  exist `not_found`, and a target another lane already holds
  `lane_target_taken` (a document conflict, not a malformed request, and the
  code `automation.add_lane` gives). The engine's own passes name the lane
  that holds the target, or a derived id ("Automation", Write modes, item 8),
  so they meet none of the three.
  The effect. The old points with `start <= position <= end` are removed and
  `points` take their place. A guard point is added at `start - 1` and at
  `end + 1` holding the old curve's value there, so the lane is unchanged
  outside the range; a guard is skipped where an old point already sits, at
  `start = 0` and at `end = kMaxPositionMagnitude`. The old curve is the
  lane's points whether or not it reads, evaluated as "Lanes and evaluation"
  does and rounded to the nearest integer, halves away from zero (an amplitude
  of 0 is `INT32_MIN`); for a lane that is absent or has no points it is the
  target's static value (0 for an absent master). `read` becomes true: a new
  lane reads, and a pass on a lane with `read` false turns it on in the same
  revision, so what was written is heard on the next playback, the override
  can hand over to the lane without a jump, and one undo restores the points
  and `read` together (Cubase turns R on with W; here the pass does it
  because arming cannot change the document). More than 65,536 points after
  the merge is `too_many_points`. The target's static value is not changed.
  There is no `lane_domain_mismatch`, `invalid_range` or
  `invalid_lane_value`: lanes have no music domain, and a bad range or value
  is `invalid_lane_points`.
- The document format is `siann.session_document.v5` from m6a-lanes: v5 may hold
  `automationLanes`. v1 to v4 are read through migrations that add nothing
  (every entity and document hash is kept); a v1 to v4 document that carries
  `automationLanes` is rejected (`unknown_field`). From m6a-lanes to
  m6b-midi-model, which brings v6 (below), the engine wrote v5, and an earlier
  bundle was rewritten at its next checkpoint while its journal records stayed as
  written.
- M6b MIDI in the document (m6b-midi-model; decided by Fable, delegated by the
  maintainer, 2026-12-20):
  - Track kind. `Track.kind` is `audio` or `instrument`. `kind` stays in the
    track's JSON as it always was: `"audio"` for an audio track, so earlier
    documents and their hashes are unchanged, and `"instrument"` for an instrument
    track. An instrument track holds MIDI clips and no audio clips, and has the
    fader, inserts, sends, output, monitor mode, notes and automation lanes of any
    track. `track.add` takes an optional `kind` (absent is `audio`; anything else is
    `invalid_params`). No command changes a track's kind.
  - `Track.midiInput` `{port, channel}`, on an instrument track only, omitted while
    absent: `port` an integer >= 0, an index into the engine's open MIDI inputs
    (the document never names a device), `channel` 0 for every channel, else 1 to
    16. Command `track.set_midi_input {trackId, input: {port, channel} | null}` is
    one undoable revision declaring exactly `{track:<id>}`.
  - `midi_clip` is a document entity of its own, `{schema:
    "siann.entity.midi_clip.v1", id, trackId, position, length, events, lane?,
    muted?}`, ref `midi_clip:<id>`, with its own Merkle leaf. `position` is `{domain:
    "music", value: "<ticks>"}`, `length` ticks as a decimal string, with
    `position.value >= 0`, `length >= 1` and `position.value + length <= 2^42`.
    `lane` (0 to 255, omitted while 0) and `muted` (written only as `true`) are as
    on `Clip`.
  - An event is `["<tick>", status, data1, data2]`: the tick a decimal string
    relative to the clip's start, the other three JSON integers. Ticks are
    non-decreasing (a chord shares one) with `0 <= tick <= length`, the end
    included, where a take that ends on a sounding note gets its note-off. `status`
    is a channel voice status, 0x80 to 0xEF; `data1` and `data2` are 0 to 127, and
    `data2` is 0 for a program change (0xC0) and a channel pressure (0xD0), which
    have one data byte, so a message has one encoding. At most 65,536 events; a clip
    may have none. Events on one tick keep their list order. The pairing of note-ons
    and note-offs is not validated.
  - The `midiClips` table is sorted by id and omitted from the JSON while empty, so a
    document without MIDI clips keeps its hash.
  - Commands, each one revision, undoable, usable as a plan step with a preview and
    listed by `command.list`, declaring exactly `{midi_clip:<id>}`:
    `midi_clip.place {clipId, trackId, position, length, events, lane?, muted?}`,
    `midi_clip.remove {clipId}`, `midi_clip.move {clipId, position, trackId?}`,
    `midi_clip.set_events {clipId, events}` (replaces the whole list) and
    `midi_clip.set_mute {clipId, muted}`. A used id is `already_exists`, an unknown
    clip or track `not_found`, and everything else the rules above refuse (a position
    in the audio domain, a range, an event, a 65,537th event, a missing, mistyped or
    extra field) `invalid_params`. No command changes a MIDI clip's length: remove it
    and place it again.
  - Kinds do not mix, and a refused command commits nothing. On an instrument track
    `clip.place`, `clip.move` with its `trackId` and `track.set_input` (null
    included) are `invalid_params`; on an audio track `midi_clip.place`,
    `midi_clip.move` with its `trackId` and `track.set_midi_input` (null included)
    are. `track.set_monitor` stays valid on both (thru uses it, m6b-midi-input).
    `record.arm` on an instrument track arms it on its `midiInput` (m6b-midi-record,
    "MIDI", MIDI recording); `siann-cli record` refuses one with `invalid_params`
    before it records.
  - `track.remove` removes the track's MIDI clips in the same revision and declares
    them (`midi_clip` in its `command.list` cascades).
  - `Document::validate` codes: `invalid_track_kind` (an instrument track with
    `input`, an audio track with `midiInput`, an audio clip on an instrument track, a
    MIDI clip on an audio track), `invalid_midi_input`, and for a MIDI clip
    `unknown_track`, `position_out_of_range`, `invalid_clip_length`,
    `invalid_midi_events` and `too_many_events`. A value that is not of the shape
    above (an audio domain, `lane: 0`, `muted: false`, an event that is not four
    values, a status or data value that does not fit a byte) is `invalid_field` when
    the entity is read. A rollback that would put back a clip whose track was removed
    or added again with the other kind is `rollback_conflict` naming the track.
  - A MIDI clip plays the instrument in its track's first slot since m6b-midi-graph
    ("MIDI"). An edit of one takes the ordinary recompile, like an audio clip's.
  - The document format is `siann.session_document.v6`: v6 may hold `midiClips`, a
    track of kind `instrument` and `Track.midiInput`. v1 to v5 are read through
    migrations that add nothing (every entity and document hash is kept) and are
    rejected when they carry any of the three (`unknown_field` for `midiClips` and
    `midiInput`, `invalid_field` for the kind). From m6b-midi-model to
    m6c-groups-vca, which brings v7 (below), the engine wrote v6, and an earlier
    bundle was rewritten at its next checkpoint while its journal records stayed
    as written.
  - The app holds the clips in its read model and draws none (no MIDI UI is in M6b,
    "MIDI"); an instrument track has its header and its strip like any track.
    Their audio input and record enable are there too, and the engine refuses them
    (`invalid_params`, `no_input`); the feature that brings the MIDI UI replaces them.
- M6c `vca` and `group` (m6c-groups-vca; decided by Fable, delegated by the
  maintainer, under the Cubase-reference ruling of 2026-11-15: a link group plus a
  VCA fader, research/2026-11-13-cubase-reference.md 5.7):
  - `vca` is a document entity of its own, `{schema: "siann.entity.vca.v1", id,
    name, gainMilliDb, mute}`, ref `vca:<id>`, with its own Merkle leaf.
    `gainMilliDb` has the track gain's range, JSON form and error (`invalid_gain`);
    `name` follows the Names rule (`invalid_name`). A VCA has no audio path, no
    pan, no solo and no inserts: it only scales its members ("Channels and I/O",
    M6c derived gain).
  - `group` is a document entity of its own, `{schema: "siann.entity.group.v1",
    id, name, members, vcaId?}`, ref `group:<id>`, with its own Merkle leaf.
    `members` is a sorted, duplicate-free list of refs `track:<id>` or `bus:<id>`
    (it may be empty); `vcaId` names the group's VCA and is omitted while the
    group has none.
  - `Document::validate` codes: a member or a `vcaId` that names no entity is
    `unknown_entity`; a member ref that is not `track:<id>` or `bus:<id>` (the
    master, a VCA, a group, anything else), an unsorted or duplicated `members`
    list is `invalid_field`; a channel that is a member of two groups is
    `group_conflict` (reported on the later group in id order). So a channel has
    at most one VCA, and VCAs do not nest.
  - The `vcas` and `groups` tables are sorted by id and omitted from the JSON
    while empty, so every v1 to v6 document, checkpoint and fixture keeps its
    entity and document hashes.
  - VCA commands, each one revision declaring exactly `{vca:<id>}`, undoable and
    usable as a plan step: `vca.add {vcaId, name}` (a VCA at 0 dB, not muted;
    `already_exists` on a used id), `vca.rename {vcaId, name}`,
    `vca.set_gain {vcaId, gainMilliDb}`, `vca.set_mute {vcaId, mute}`, and
    `vca.remove {vcaId}`, which also clears `vcaId` in every group that names the
    VCA and declares those groups as cascades (`vca.remove: [group]` in
    `command.list`). No member track or bus is declared or changed by any VCA
    command: its entity hash holds, and it is absent from the journal's diff and
    from `session.changed`.
  - Group structure commands, each one revision declaring exactly `{group:<id>}`:
    `group.add {groupId, name, members?, vcaId?}` (`members` default empty,
    `vcaId` a VCA's id when given: a group without a VCA leaves the field out, and
    `vcaId: null` is `invalid_params` here, `null` being `group.set_vca`'s way to
    clear it; `already_exists` on a used id), `group.remove {groupId}`,
    `group.rename {groupId, name}`, `group.set_members {groupId, members}` and
    `group.set_vca {groupId, vcaId | null}`. `members` is given in any order and
    stored sorted; a duplicate is `invalid_params`, a member already in another
    group `group_conflict`.
  - Group edits, each ONE revision declaring every member and not the group:
    `group.adjust_gain {groupId, deltaMilliDb}` adds the difference to each
    member's own gain (a member at minus infinity stays there; if any member would
    leave the gain range the command is `invalid_gain` and nothing changes;
    automation lanes are not touched), `group.set_mute {groupId, mute}` and
    `group.set_solo {groupId, solo}` set each member's flag. One undo restores
    every member. On a group with no members each of the three is still one
    revision: it declares nothing, changes no entity (the document hash holds and
    the journal record's diff is empty) and is undone like any other. Its
    params are checked all the same (a missing or mistyped field is
    `invalid_params`); with no member there is no gain to leave the range, so no
    `invalid_gain`.
  - An unknown group, VCA or member is `not_found`; any other field, a missing or
    mistyped one included, `invalid_params`.
  - `track.remove` and `bus.remove` drop the removed channel from its group's
    `members` and declare that group (`group` in their `command.list` cascades).
  - Out of scope in M6c: automation lanes and gestures on a VCA (a lane target
    `vca:<id>` stays `invalid_lane_target`, and `invalid_params` from
    `automation.add_lane`, like any target the lanes do not take), VCA solo, nested VCAs, and linking any
    parameter other than gain, mute and solo. No UI ships with this feature: the
    app learns the two entity types so that a `session.changed` naming them does
    not break its sync (the UI redesign's "Groups, VCA, link groups" row has no
    feature in the M6c manifest yet).
  - The document format is `siann.session_document.v7`: v7 may hold `vcas` and
    `groups`. v1 to v6 are read through migrations that add nothing (every entity
    and document hash is kept); a v1 to v6 document that carries either table is
    rejected (`unknown_field`). The engine always writes v7, and an earlier bundle
    is rewritten as v7 at its next checkpoint while its journal records stay as
    written.

### siann-command (pure C++) — the core of SIANN

#### Commands and jobs

```text
<<interface>> Command                pure document transform
  +id(): string                      e.g. "track.add", "clip.place", "plugin.insert"
  +validate(const Document&): Result<DeclaredEffects>
  +apply(const Document&): Result<Document>
  +toJson() / fromJson()

<<interface>> Job                    side-effecting work with a result
  e.g. media.import, render.bounce, plugin.instantiate, plugin.capture_state
  +start() -> JobId; progress events; on completion emits a pure Command
  (e.g. media.add with the resulting hashes) that enters the history
```

- Replaying the journal replays only pure commands and must reproduce identical
  document hashes. Jobs are never re-executed by replay; their outputs (media,
  blobs) are content-addressed files.
- A job first makes its outputs durable (media and blob files written and flushed),
  then submits a pure command carrying their hashes and descriptors. Example:
  `plugin.instantiate` (job, main thread) produces a state blob, then
  `plugin.insert {trackId, index, slotId, descriptor, stateBlob}` (pure command) enters the
  history. `media.import` produces files, then `media.add` enters the history.
- Rebuilding a document never requires a plugin to be installed or instantiable.
  Instantiation happens when audio starts; a plugin that cannot be loaded is shown as
  `missing` with its stored state preserved.
- `validate()` returns the declared effects, including cascades (deleting a bus
  lists the sends it removes). After `apply()`, the processor diffs the two
  documents; the actual changed IDs must be a subset of the declared ones, otherwise
  the command fails and nothing is published. The journal records the actual diff.
- VCA and group effects on derived values (effective gain) are not "touched" entities.
  Defined by m6c-groups-vca (siann-model, M6c `vca` and `group`): `vca.add`,
  `vca.rename`, `vca.set_gain`, `vca.set_mute` and `vca.remove` declare exactly
  `{vca:<id>}` (`vca.remove` also the groups whose `vcaId` it clears, as
  cascades), and a member's heard gain changes with no member declared, diffed or
  in `session.changed`. `group.add`, `group.remove`, `group.rename`,
  `group.set_members` and `group.set_vca` declare exactly `{group:<id>}`.
  `group.adjust_gain`, `group.set_mute` and `group.set_solo` are ONE revision each
  that declares every member (and not the group), so one undo restores them all.
  `track.remove` and `bus.remove` cascade to the group of the removed channel.
- Automation commands (m6a-lanes): `automation.add_lane`, `automation.remove_lane`,
  `automation.set_points` and `automation.set_read`, each one revision declaring
  exactly `{automation_lane:<id>}`; their parameters, codes and cascades are in
  "siann-model" (M6a `automation_lane`). `automation.write_pass`
  (m6a-write-passes) declares the same single ref, the lane it writes or
  creates; its payload, effect and codes are in "siann-model" (M6a
  `automation.write_pass`).
- Take lanes (m6b-clip-lane): `clip.set_lane {clipId, lane}` is one revision
  declaring exactly `{clip:<id>}`, and `clip.place` takes an optional `lane`; the
  rules and codes are in "siann-model" (M6b take lanes).
- MIDI (m6b-midi-model): `track.add` takes an optional `kind`;
  `track.set_midi_input` declares exactly `{track:<id>}`, and `midi_clip.place`,
  `midi_clip.remove`, `midi_clip.move`, `midi_clip.set_events` and
  `midi_clip.set_mute` exactly `{midi_clip:<id>}`; `track.remove` cascades to the
  track's MIDI clips. The rules and codes are in "siann-model" (M6b MIDI in the
  document).

Jobs v0 (m3-mcp). The first job is the offline render behind the protocol's
`render.start` and the MCP `render` tool:

- `render.start {name, start?, frames?}` snapshots the head document (immutable)
  and queues an offline render on the offline-render thread to
  `<bundle>/renders/<name>.wav`. `name` must match `^[A-Za-z0-9._-]{1,64}$` (and is
  not `.` or `..`); anything else is `invalid_params`, so an agent cannot name a
  path. `start` and `frames` are sample counts as decimal strings (default: the
  whole document, as `engine::renderOffline`). The file is written atomically
  through siann-io. Result `{jobId: "job_<n>", kind: "render", state: "queued"}`.
- `job.status {jobId}` returns `{jobId, kind, state: queued | running | done |
  failed, result?: {path, frames, sampleRate, channels, contentHash}, error?:
  {code, message}}` (`contentHash` is `sha256:<hex>` of the written file; `frames`
  is a decimal string). An unknown id is `not_found`. A failing render ends
  `failed` with the `EngineError` code (`media_missing`, ...).
- Jobs are in-memory, run one at a time in creation order, and are not
  journaled. A render emits no command (nothing in the document changes), unlike
  `media.import` and `render.bounce`. A job event (`job.changed`) is deferred; clients poll
  `job.status`.

Jobs v0, import (m5b-engine-project-media, UI redesign UR-2 and E-5):

- `media.import {path, clientImportId}` queues a job of kind `media.import` on the
  jobs worker (the same one-at-a-time queue as render and peaks jobs). `path` is an
  absolute path to a WAV or FLAC file (a relative or UNC path is `invalid_params`
  and no job); `clientImportId` is a string of 1 to 128 bytes the client picks.
  The answer is `{jobId, kind: "media.import", state: "queued"}`. A request with a
  `clientImportId` the served session has seen answers that first job's
  `{jobId, kind, state}` and starts nothing (a new `requestId` too: retries after a
  lost answer stay single).
- The worker reads the file, decodes it in chunks through a decoder seam
  (`media::AudioSource`), converts it to the session rate when it differs (r8brain,
  in chunks; the output is byte for byte `encodeWavFloat32(resample(decode(x)))`,
  so the hashes M1 recorded hold), checks a cancel flag between chunks, writes
  `media/<sha256>.<ext>` and `peaks/<sha256>.peaks` atomically, and records which
  of those files it created. A file at the session rate is stored byte for byte.
  The command thread then commits `media.add {mediaId, contentHash, originalHash?,
  format, channels, sampleRate, frames, name}` as one revision (published as
  `session.changed`), and only then is the job `done`. The worker never touches
  the session, and the command thread never decodes or converts: transport and
  every other request are answered while a long file converts.
- The server picks `mediaId` as `med_<n>`, `n` one above the highest `med_<n>` any
  revision of the history holds (as slot ids). `name` is the source file's base
  name, cut at a code point boundary to 255 UTF-8 bytes.
- Content the head document already holds (a media entity with the same
  `contentHash`) commits nothing: the job ends `done` with that entity's
  `mediaId`, `existing: true` and the head revision.
- `job.status` of an import adds `progress: {framesDone, framesTotal}` (decimal
  strings, source frames) while it runs, and its result is `{mediaId, revision,
  contentHash, name, frames, sampleRate, channels, converted, existing?,
  originalHash?}` (`originalHash` when it converted).
- A failure commits nothing and removes every file the job created; a file the
  bundle held before the job is never removed. Codes: `not_found` (no file at
  `path`), `unsupported_media` (neither WAV nor FLAC), `decode_failed` (a truncated
  or damaged file), `too_large`, `io_error`, `cancelled`, and the `CommandError`
  code of a rejected `media.add`. `session.open`, `session.create` and stopping the server
  cancel every queued and running import and recover job (a running one stops at its next chunk;
  a blocked decoder is interrupted through the seam), which ends `failed` with
  `cancelled`; neither the old nor the new session gets a revision.

Jobs v0, recover (m6b-commit-off-thread; "Recording"):

- `record.recover_take {takeId, accept: true, trackId?}` queues a job of kind
  `record.recover_take` on the jobs worker, which prepares the take; the command
  thread commits it. `job.status` has no `progress`; the result is `{revision,
  takeId}`, `revision` as `command.execute` answers it. A take committed before
  answers a job that is already `done`.
- A failure commits nothing and the take stays pending. Codes: `cancelled`
  (`session.open`, `session.create`, the server's stop), `io_error`, the codes of
  `record.recover_take` in Protocol v0 item 28, and the `CommandError` code of a
  refused commit.
- For both kinds of job that commit, what fails after the revision is journaled
  (telling subscribers, following it in the sound) does not fail the job, and no
  file the revision names is removed.

Jobs v0, bounce (m6c-bounce; "Graph ownership", Bounce; "siann-graph and siann-engine",
Bounce and stems):

- `render.bounce {name, targets?, start?, frames?}` queues a job of kind
  `render.bounce` on the jobs worker (the offline-render thread). `name` follows
  `render.start`'s rule; `start` and `frames` are decimal strings with
  `render.start`'s defaults; `targets` is 1 to 256 unique strings, each `mix`,
  `track:<id>` or `bus:<id>` (default `["mix"]`). An unknown id is `not_found`,
  anything else malformed `invalid_params`, and no job starts. The answer is
  `{jobId, kind: "render.bounce", state: "queued"}`.
- Each output is stereo 32-bit float WAV at the session rate, written durably as
  `media/<sha256>.wav` with `peaks/<sha256>.peaks` (the import job's file rules,
  nothing under `renders/`). The command thread then commits ONE revision holding
  one `media.add` per new content (`mediaId` picked as import does; `name` is
  `<name>` for `mix` and `<name> - <channel name>` for a stem, cut at a code point
  boundary to 255 UTF-8 bytes), and only then is the job `done`. Content the head
  already holds, or two outputs with equal bytes, adds no second entity
  (`existing: true` on the later output); when nothing is new no revision is
  committed.
- `job.status` adds `progress: {framesDone, framesTotal}` (decimal strings, output
  frames) while it runs; the result is `{revision, sourceRevision, outputs:
  [{target, mediaId, contentHash, name, frames, sampleRate, channels,
  existing?}]}` in `targets` order (`revision` is the head after the job,
  `sourceRevision` the head whose graph was rendered).
- A failure commits nothing and removes every file the job created; a file the
  bundle held before is never removed. A head whose graph cannot be built fails
  the job with its `EngineError` code before a block is rendered ("Graph
  ownership", Bounce, item 5). Codes: `bounce_unavailable`, `recording`,
  `audition_active`, `gesture_open`, `not_found`, `invalid_params`, `bounce_active`, the
  `EngineError` codes (`media_missing`, ...), `io_error`, `cancelled`
  (`session.open`, `session.create`, the server's stop, which wait for the render
  loop to end before the session changes), and the `CommandError` code of a
  refused commit.
- Jobs are still not journaled and never re-run by replay; only the `media.add`
  revision is.

Jobs v0, plugins (m4-plugin-node; decided by Fable, delegated by the maintainer, 2026-11-08):

- `plugin.instantiate {trackId, index, descriptor: {format, path?, uid?},
  stateBlob?}` (in place of `trackId`, `busId` from m5b-engine-buses-sends or
  `master: true` from m6c-engine-master-channel: exactly one owner, the master's
  plugin instantiated with two channels as a bus's) runs on the command thread (the main thread in M4) inside the
  request, not on the worker: it resolves the descriptor through the plugin
  registry (Protocol v0 item 21; m5-plugin-registry) and instantiates the
  approved install's path, never one the request names and never with a probe of
  its own (the probe is `plugin.approve`'s), writes the
  state blob to `<bundle>/blobs/<sha256 hex>` durably (or uses the blob it was
  given), commits `plugin.insert {trackId, index, slotId, descriptor, stateBlob}`
  as its completion command, and answers `{jobId, kind: "plugin.instantiate",
  state: "done", result: {revision, slotId, descriptor, stateBlob, latencyFrames,
  tailFrames, capabilities}}` at once (`capabilities` are the six `PluginHost`
  flags as booleans). A failure is `state: "failed"` with its code: before any
  plugin host is reached, `plugin_not_registered` (no registered install at the
  path, message `unregistered_path`; no approved install of the uid, or several
  and no path; an install whose own path is refused) or `plugin_not_approved` (a
  registered install that is not approved); then the `PluginError` code
  (`plugin_load_failed`, `plugin_not_found`), or `no_plugin_host` for vst3 and au
  in a core-only build. A UNC path or a path inside the bundle in the descriptor
  is `invalid_params` and no job. The worker's one-at-a-time order covers render and bounce jobs only. The
  instance enters the instance table under the new slot id, so the next compile
  reuses it instead of loading the plugin again.
- Slot ids (fix round 1 of m4-plugin-node): the server picks
  `slt_<n>` with `n` one above the highest `slt_<n>` any revision of the history
  holds, so an id freed by `plugin.remove`, `track.remove` or an undo is never
  handed out again, like every other entity id. A client's `plugin.insert` may
  still name a free id that an earlier revision used; the instance table pins
  instances by entry, not by slot id, so a slot whose plugin, path or state blob
  differs from its entry gets a new instance at once (the old one keeps
  processing in the graphs that pin it and goes when they retired), and an
  unchanged slot keeps its instance.
- `render.start` keeps its snapshot semantics when the document holds plugin
  slots: the request, on the command thread, instantiates one instance per slot
  from its state blob before the job is queued; the offline-render thread drives
  those instances and nothing the live graph pins; a slot whose plugin cannot be
  loaded renders as pass-through, like a missing plugin in playback; the instances
  return to the command thread for destruction on the tick after the job ends. The
  live graph never moves to the offline driver for `render.start`. Moving the live
  graph (playback stopped, ducked) is bounce and export of the heard graph, M6c
  ("Graph ownership"). An agent's render therefore never interrupts playback, at
  the cost of a second instance set for the render's duration.

#### Revision DAG — single history

```text
Revision { id, parents, documentHash, cause, actor, time }   (envelope)
cause ∈ { create, command, plan(transaction), undo, redo, rollback, branch-merge, recovery }
```

`create` is the cause of the first revision (the journal's create record, which
carries the initial document).

- `id`, `parents`, `actor` and `time` are envelope data and are never part of the
  document or its hash. `documentHash` is the document hash defined in "Canonical
  JSON and hashes".
- Undo produces a new revision ID whose `documentHash` equals the earlier revision's.
  Revision identity and document identity are therefore different things, and tests
  compare `documentHash`, not revision IDs.

- Every published document is a revision. The journal is the append-only log of
  the DAG.
- Undo creates a new revision whose document equals an earlier one (like `git
  revert`); it is journaled. Redo likewise.
- A rollback revision records `target` (the rolled-back plan's revision ID) like
  undo and redo; replay recomputes the inverse from the DAG and must reproduce the
  recorded envelope.
- A plan applies as one transaction producing one revision.
- A proposal branch is a DAG branch. Committing it creates a merge revision on main;
  discarding it leaves it unreachable (kept in the journal for audit).
- Rollback of an applied plan: the plan's affected entities are the entities in
  its revision's recorded diff (added, removed, modified). If every one of them is
  unchanged at the current head (same entity hash; an added entity still present, a
  removed entity still absent), an inverse revision is created: the head document
  with those entities restored to their state in the plan revision's parent.
  `root` is shared session state, so it is compared and restored per field, not
  by entity hash: the plan owns only the root fields it changed (`name`,
  `sampleRate`, `tempo`; `trackOrder` as a whole only if it reordered tracks it
  neither added nor removed) and the order slots of the tracks it added or
  removed. Later unrelated root edits (another track added or removed, a rename,
  a tempo change) are kept and are not a conflict, so every track-adding plan
  stays rollbackable; a plan-removed track goes back right after its nearest
  earlier neighbour in the old order that is still present, or first. The
  inverse document must pass document validation like any command result; an
  entity that a later revision references (a clip placed on a plan-added track or
  media) is reported as a conflict on that referenced entity. Otherwise rollback is
  refused with `rollback_conflict` and the conflicting entities are listed. No
  automatic three-way merge in v1. Rollback changes only the document. Files the
  plan's jobs produced (media, blobs, renders) stay in the bundle,
  content-addressed and merely unreferenced; removing them is a separate explicit
  purge, never a side effect of rollback. The plan's revision is the `plan`
  revision on main or the `branch-merge` revision that landed a proposed plan
  (m3-mcp); both carry their diff against the first parent, from which the
  inverse is computed.

Decisions of 2026-11-05 (m3-audition):

- Branches. A proposal branch (id `p1`, `p2`, ... in creation order) starts at a
  base revision that is reachable from main's head. Its commits are revisions
  like any other (ids `r<n>` in commit order across main and every branch, cause
  `command` or `plan`, one parent: the branch's previous tip or the base). They
  never move main's head and never enter main's undo stack. Opening and
  discarding a branch are not revisions.
- Merge rule. The branch's write set is the union of the entities in its
  revisions' diffs. Merging is refused with `branch_conflict`, listing the
  entities as `"<type>:<id>"`, when any of them has a different entity hash at
  main's head than at the base revision (an entity added or removed on main
  counts as changed); nothing changes then. Otherwise the branch's commands, in
  order, are applied to main's head as one transaction. The result is one
  revision with cause `branch-merge`, parents `[main head, branch tip]`, the
  branch's commands, and a diff against main's head (so it lists only the
  branch's entities). If that diff would name an entity outside the write set
  (the commands reach further on main's head, e.g. `track.remove` also removing
  a clip main placed on the track since the base), or an entity of the write
  set does not come out as at the branch tip, the merge is refused with
  `branch_conflict` listing those entities. The merge closes the branch, enters main's undo stack
  (one undo restores the pre-merge document, through the first parent) and
  clears redo. No three-way merge in v1. The checked entities are the write set
  plus, for a branch a plan was proposed onto (below), every entity of that
  plan's `readSet` and `writeSet`: merging a proposed plan is never less strict
  than applying it on main, so an entity the agent declared it read that main
  changed since the base also refuses the merge with `branch_conflict`.
- Discard closes the branch. Its revisions stay in the history and the journal,
  findable by id, but unreachable: a revision is reachable when it is main's head
  or an ancestor of it through any parent.
- Proposed plans. Proposing an approved plan opens a branch at its
  `baseRevision` and commits its steps there as one revision with cause `plan`.
  The plan stays `approved` (no new state; `siann.plan.v1` is unchanged) and the
  plan store links it to the branch (one open branch per plan, one plan per
  branch). While linked, the plan cannot be applied on main, proposed again or
  rejected (`invalid_state`); discard the branch first. Merging the branch
  lands the plan: `state: applied`, `appliedRevision` = the merge revision.
  Discarding the branch removes the link and leaves the plan `approved`. The
  link is in-memory like the plan store and, like open branches, does not
  survive a restart.
- Restart rule. Open proposals do not survive a restart: branch creation and
  discard are not journaled. On open every branch revision is replayed (findable,
  unreachable unless merged) but no branch is open. A branch commit's journal
  record carries the optional record field `branch: "p<n>"` (outside the
  envelope, so not in any hash but the record checksum), because parents alone
  cannot tell a branch commit from a main commit when the branch starts at main's
  head. The schema stays `siann.journal_record.v1`: `parents` is already an array
  and journals without the field read unchanged. A merge record carries `branch`
  too, for audit; replay rebuilds it from its parents and commands, and new
  branch ids continue after the highest recorded one.
- The checkpoint is verified against the revision its `head.id` names, not the
  revision at index `coversSeq`: with branches, the newest record need not be
  main's head.

#### Plans

```text
Plan
  -steps: Command[]
  -baseRevision
  -readSet, writeSet: entity IDs with their content hashes at baseRevision
  -hash: "sha256:<hex>" over JCS canonical JSON
  -state: draft | validated | approved | rejected | applied | rolled_back
```

- Staleness is per entity: a plan stays valid while every entity in its read and
  write sets is unchanged since `baseRevision`. A user moving an unrelated fader
  does not invalidate an agent's plan.
- Approval re-validates against the current revision. If stale, approval returns
  `plan_stale` with the changed entities; the agent regenerates. Sessions are never
  locked while plans wait.
- Partial approval produces a new sub-plan (new hash) containing the approved steps,
  re-validated against the current revision; the original plan is marked rejected.
- A `validated` plan can be heard, whole or with some of its steps, without being
  approved or split (`audition.preview`, m5c-engine-audition-ticked; "Proposal
  audition (A/B)"). Previewing is not a state: the plan keeps its hash and state,
  and no sub-plan is stored (`PlanStore::previewDocument` is const).

Decisions of 2026-11-04 (m3-plans):

- Plan JSON is `siann.plan.v1`:

  ```text
  { schema: "siann.plan.v1", baseRevision: "r12",
    steps: [ <command objects as accepted by prepare> ],
    readSet:  [ {type, id, hash} ... ],
    writeSet: [ {type, id, hash} ... ],
    parentPlan?: "sha256:...",                       (sub-plans only)
    hash?, state?, approvedBy?, approvedAt?, rejectedBy?, rejectedAt?,
    rejectionNote?, appliedRevision? }                (lifecycle, not hashed)
  ```

  Entity set entries are sorted by `(type, id)` compared as byte strings, with no
  duplicates. `hash` is the entity hash at `baseRevision`, or `null` when the entity
  is absent there (a plan that creates it). Unknown fields are rejected.
- The engine computes `writeSet` as the union of the declared effects of
  `prepareTransaction(steps)` at `baseRevision`; a submitter cannot narrow it. The
  submitter supplies `readSet` IDs (may be empty); the engine resolves them to
  hashes at `baseRevision`. An unknown entity type or an unknown `baseRevision` is
  rejected (`invalid_params`, `not_found`).
- Staleness check: for every entry of `readSet` and `writeSet`, the head's entity
  hash equals the recorded one (absent matches `null`). Otherwise `plan_stale`
  carries `changedEntities`, sorted like the sets, each `"<type>:<id>"` with
  `change` = `added` (recorded `null`, now present), `removed` or `modified`.
  When every recorded hash matches but the head is not the base, the check also
  replays the steps on the head and on `baseRevision`: a `writeSet` entity whose
  result differs between the two is `modified` (m5b-engine-markers: a step whose
  result depends on more than its declared set, `marker.add` without a number,
  would otherwise apply an entity other than the one previewed and approved).
  The replay also diffs the head against the steps' result on it: an entity the
  steps change on the head that is not in `writeSet` is stale too, with its
  change from `baseRevision` to the head (`modified` when it is as at the base).
  A cascade reaches what the head holds, so a `track.remove` also removes a clip
  placed on the track since the base and a `bus.remove` also reroutes a track,
  bus or send routed to the bus since; the reviewer saw none of them
  (fix/plan-stale-cascades, the rule `History::merge` applies to a proposal
  branch). A replay that fails on the head adds nothing; apply then refuses with
  the command's own error, as before.
  `plan_stale` never changes the plan's state; an undo that restores the recorded
  hashes makes the plan valid again (per entity, not per head revision).
- Approval (full or partial) needs a `validated` plan, rejection a `validated` or
  `approved` one (`invalid_state` otherwise). Apply needs an `approved` plan, re-runs the staleness check, commits
  the steps as one revision with cause `plan`, sets `state: applied` and records
  `appliedRevision`. The journal record format is unchanged; the plan-to-revision
  link lives in the plan store.
- Partial approval with step indexes (a non-empty proper subset; duplicates and
  out-of-range indexes are `invalid_params`):
  1. Build the sub-plan: the chosen steps in original order, `baseRevision` and
     `readSet` copied, `writeSet` recomputed, `parentPlan` = the original's hash.
  2. `prepareTransaction` of the sub-plan at `baseRevision` must succeed, otherwise
     `invalid_params` with the failing step index (within the sub-plan) and nothing
     changes.
  3. Store the sub-plan as `validated` and mark the original `rejected`.
  4. Approve the sub-plan. If that is `plan_stale`, the sub-plan stays `validated`
     and the original stays `rejected`; the error names the sub-plan's hash.
- The Node bridge's file plans (`siann.import_pack_plan.v1`,
  `docs/schemas/import-pack-plan-v1.md`; m5b-bridge-cli-coverage, 2026-11-18)
  follow the same rule with their own three states, `pending` (the file
  counterpart of `validated`), `approved` and `rejected`: `workflow reject-plan`
  takes a `pending` or `approved` plan and refuses a `rejected` one (exit 1,
  nothing written), so a rejection's reviewer, time and reason are never
  overwritten. One deliberate difference: a `pending` plan whose command no
  longer matches its `integrity.commandHash` (a tampered plan, which would never
  reach `validated`) can still be rejected. Rejecting is the one safe thing to do
  with such a file, and it launders nothing: the command and hashes are copied
  unchanged, `validate-plan` still reports `command_hash_mismatch`, and a
  rejected plan is neither approvable nor applicable.
- Plans are in-memory engine state in M3 and are not persisted in the bundle.
  A plan applied by an earlier process is rolled back by its revision id
  (siann-protocol item 14, `plan.rollback {revision}`; m5b-bridge-native-client:
  the Node bridge runs one engine process per CLI invocation, so `rollback --run`
  opens the bundle its journal names and rolls back the journal's applied
  revision).

Decisions of 2026-11-15 (m5b-engine-plan-metadata; UI redesign UR-13, 4.4, 4.5 C1
and C9, E-7 and E-14):

- `siann.plan.v1` gains three optional fields beside the lifecycle fields, none of
  them hashed (see "Canonical JSON and hashes"): `title?`, `intent?` and
  `actor?: {kind: "mcp" | "ui", name}`. The schema version stays: a plan without
  them is unchanged, and the two readers that reject unknown fields
  (`Plan::fromJson`, `checkPlan` in `src/hash/plan-hash.js`) learn them. Both check
  only their shape (`title` and `intent` strings, `actor` exactly `{kind, name}`
  with a known kind and a string name; `invalid_plan` otherwise); the limits are
  the submission's.
- Limits, checked by `plan.submit` before anything is stored (`invalid_plan_metadata`
  otherwise, a new stable code; nothing is stored and no `plan.changed` goes out):
  `title` is a string of 1 to 200 UTF-8 bytes on one line, without any control
  character (U+0000 to U+001F, U+007F to U+009F); `intent` is a string of 1 to 2,000
  UTF-8 bytes without a control character other than tab, LF and CR. Both are
  measured in bytes, so a title of 67 three-byte characters (201 bytes) is refused.
  Both also refuse the display-unsafe characters, which could make a plan read
  as other text in the review (security fix after #121): the bidi formatting
  characters U+061C, U+200E, U+200F, U+202A to U+202E and U+2066 to U+2069, and
  U+2028 and U+2029, which the intent refuses too rather than reading as
  newlines (LF is its line break; renderers disagree on the separators). The
  check decodes UTF-8 and works by code point; text that is not well-formed
  UTF-8 is refused. The UI renders agent-supplied text with `dir="auto"` and
  `unicode-bidi: isolate` as a second line.
- `actor` is set by the server and never read from the request: `kind` is the
  credential's (`mcp` for the MCP token, `ui` for the UI token), `name` the MCP
  client's `initialize` `clientInfo.name` for its session, or the UI's auth frame
  `client.name` (siann-protocol, items 2 and 15). A name is sanitised: control
  characters and the display-unsafe characters above are removed (bytes that are
  not well-formed UTF-8 too), leading and trailing white space trimmed, and the rest
  cut to at most 64 UTF-8 bytes at a character boundary; an absent, non-string or
  then empty name is `"MCP client"` or `"SIANN"`. `plan.submit` refuses any param
  other than `steps`, `readSet`, `baseRevision`, `title` and `intent` (and, since
  m5b-engine-agent-requests, `request`; see below) (`invalid_params`), so an `actor` (or a `kind` or `name`) in the params never
  reaches the plan.
- They are metadata beside the plan, fixed at submission: `PlanStore::submit`
  stores them with the plan, and an identical resubmission (the same hash) returns
  the stored plan unchanged whatever title, intent or actor it carries. Partial
  approval copies the parent's `title`, `intent` and `actor` onto the sub-plan.
  Approval, the staleness check, apply, rollback and propose never read them.

Decisions of 2026-11-15 (m5b-engine-agent-requests; human gate
`agent-request-shape`; siann-protocol item 32):

- A plan can answer an agent request: `plan.submit {..., request: "arq_<hex>"}`.
  The link is not part of the plan: it is not hashed (the same steps with and
  without `request` have the same hash), it is not a field of `siann.plan.v1`, and
  it is stored on the request (`request.plan` = the plan's hash), never in the plan
  store. It is accepted only from the MCP credential whose agent is the request's
  addressee, and only while the request is `pending` or `taken`; otherwise the
  submission is refused before anything is stored (`invalid_params` for the UI
  credential, `request_not_open` for another agent or a closed request, `not_found`
  for an unknown id). The request then counts as `answered`, and the plan is
  `validated` like any other: it waits for the user's approval. An identical
  resubmission returns the stored plan, as above, and links it.
- Threat: a request executes nothing. Its text and context are data handed to an
  agent, and the agent's only way into the document stays a plan the user approves
  (or a `trusted` tool the user granted); answering a request with a plan changes
  neither the plan's state nor the head revision.

#### Journal as write-ahead log

- `journal.ndjson` in the session bundle, append-only. One line is one complete
  record and one record is one revision: schema `siann.journal_record.v1`, a
  sequence number `seq` (decimal string, contiguous from 1), the revision envelope,
  the commands, or the undo/redo/rollback target, the actual diff, and a SHA-256 over the JCS of the record without
  that field.
- Commit order for every revision:
  1. Everything the revision references (media, blobs) is written and flushed, and
     on POSIX its directory is flushed.
  2. The journal record is appended and flushed.
  3. Only then is the revision published to the engine and the client answered.
- Checkpoints: the full document is written every N revisions or M seconds, carrying
  `coversSeq`, the last journal sequence it includes. It is written to a temp file,
  flushed, then atomically replaced (`rename` plus directory flush on POSIX,
  `ReplaceFileW` or `MoveFileExW` with write-through on Windows). "Autosave" means
  checkpoint.
- Recovery on start: load the newest valid checkpoint, replay records with
  `seq > coversSeq` in order, and stop at the first record that fails to parse, fails
  its checksum, or breaks sequence continuity. Bytes from that point on are moved to
  `journal.corrupt-<time>` for diagnosis, never discarded silently. Report what was
  recovered.
- M1 never truncates or rotates the journal; it keeps all valid history. Rotation
  and compaction come later.
- M1 recovery replays the whole journal from its create record (which carries the
  initial document), so undo and redo state survive a restart exactly. Every
  replayed revision must reproduce its recorded envelope (`replay_mismatch`
  otherwise). The checkpoint is cross-checked against the revision it covers
  (`checkpoint_mismatch`), and a journal that ends before the checkpoint's
  `coversSeq` is reported (`journal_behind_checkpoint`) instead of guessed at.
  Loading the checkpoint and replaying only the tail arrives with rotation.
- Code: `siann-io` holds the durable file primitives (append with flush, atomic
  replace, directory flush; `F_FULLFSYNC` on macOS). `siann-session` holds the
  journal record format, the bundle, checkpoints and recovery, above
  `siann-command`.
- Undo history depth in memory is bounded; older revisions are reconstructible from
  checkpoints plus journal.

#### Canonical JSON and hashes

- Canonical form is RFC 8785 JSON Canonicalization Scheme (JCS): ECMAScript number
  serialization, keys sorted by UTF-16 code units, defined escaping.
- Number encoding inside hashed regions:
  - 64-bit quantities (sample positions, ticks, lengths, sequence numbers) are
    decimal strings matching `^-?(0|[1-9][0-9]*)$`, always, regardless of size.
  - Gain is an integer milli-dB JSON number in `[-144000, 24000]`, with
    `-2147483648` (`INT32_MIN`) meaning negative infinity. The sentinel is
    special-cased before any arithmetic or interpolation; ramps into or out of it run
    in linear amplitude. Mute stays a separate boolean.
  - Pan is an integer in `[-10000, 10000]`.
  - Values that are inherently floating point (normalized plugin parameters) are
    JSON numbers in ECMAScript shortest round-trip form; `-0`, NaN and infinities are
    rejected. The C++ serializer is tested against the same fixtures as Node.
  - Out-of-range values and malformed strings are rejected at validation, not
    clamped.
- Hash payloads (each carries its own `schema` field, so a change is a version bump):
  - `entityHash = sha256(JCS(entity))`, where the entity object excludes any hash
    field of its own. Root settings (sample rate, tempo map, meter map, top-level
    ID lists) form one entity with ID `root`. A marker is an entity of type
    `marker` with ref `marker:<id>` and its own Merkle leaf (m5b-engine-markers),
    so a marker edit changes neither the root's hash nor any other entity's. A MIDI
    clip is an entity of type `midi_clip` with ref `midi_clip:<id>` and its own leaf
    likewise; the ticks of its events are decimal strings, their status and data
    bytes JSON integers (m6b-midi-model). A VCA is an entity of type `vca` with
    ref `vca:<id>` and a group an entity of type `group` with ref `group:<id>`,
    each with its own leaf (m6c-groups-vca): a VCA or group edit changes no
    member's hash, and a group's `members` and `vcaId` are part of the group's
    hash alone. The left and right locators
    are a singleton entity of type `locators` with ID `locators`:
    `{schema: "siann.entity.locators.v1", id: "locators", left, right}`, both
    audio-domain frames as decimal strings, `0 <= left < right <= 2^42`
    (`invalid_locators` otherwise); it is absent until first set. The punch range of
    M5b (m5b-engine-punch-count-in) reuses it (m5-ui-engine-loop-click; the gate locators-entity-shape was
    resolved as a singleton entity on 2026-11-13, UI redesign E-1).
  - `planHash = sha256(JCS(plan))` over the `siann.plan.v1` object without exactly
    these fields: `hash`, `state`, `approvedBy`, `approvedAt`, `rejectedBy`,
    `rejectedAt`, `rejectionNote`, `appliedRevision`, and the metadata `title`,
    `intent` and `actor` (m5b-engine-plan-metadata: a plan titled or not, by
    whoever, has one hash). `parentPlan` is hashed, so a
    sub-plan never shares its parent's hash. Both implementations pass
    `fixtures/plan/plan-hash.json` (`siann.plan_hash_fixtures.v1`, generated by
    `scripts/generate-plan-fixtures.js`); input that cannot be canonicalized is
    `plan_not_canonicalizable`, a malformed or unsorted entity set is
    `invalid_entity_set`, any other malformed plan is `invalid_plan`.
  - `documentHash` is the RFC 6962 Merkle Tree Hash over leaves sorted by
    `"<entityType>:<id>"`. Leaf input is `0x00 || "<entityType>:<id>" || 0x00 ||
    entityHashBytes`; internal nodes are `0x01 || left || right`; the split rule and
    the empty tree follow RFC 6962 section 2.1.
  - All hashes are written as `sha256:<lowercase hex>`.
- `observationHash` in the harness spec is the `documentHash`. It identifies a full
  snapshot. Direct commands may require it unchanged; plans keep per-entity
  staleness through `readSet` and `writeSet`.
- The Node bridge switches to JCS (a schema version bump of the plan format), and a
  shared fixture set covers numbers (`1.0`, `1e21`, `-0`), non-BMP keys and escapes.
  Both implementations must pass the same fixtures, including Merkle trees of 0, 1,
  2, 3 and 5 leaves, the gain sentinel and the 64-bit string rule. These rules are
  added to the harness engineering spec sections 1.2 and 1.4.

### siann-graph and siann-engine

```text
GraphCompiler
  +compile(const Document&, const PreparedGraph* previous) -> PreparedGraph*
   - topological order; feedback only through explicit delayed returns
   - latency model and compensation delays
   - state migration by entity ID
   - flattened clip lists, automation segments, tempo lookup

PreparedGraph   nodes (TrackNode, ClipPlayerNode, MidiSourceNode,
                PluginNode, BusNode, SendNode, InputNode,
                DiskWriterTap, MeterNode, FakeLatency in test builds), schedule,
                epoch. There is no sidechain node: a keyed slot's PluginNode
                has a second input port, the key, fed by an ordinary edge
                (m6c-sidechain)

Engine
  +process(block)       audio callback: drain graphInbox, paramInbox; render;
                        push outboxes
  +renderOffline(range, target)   same graph code, driven by a non-realtime loop;
                        the output is shifted by the graph's total latency so
                        it lines up with the timeline
                        (M1: a synchronous driver that owns its graph exclusively;
                        compile, render and destroy happen on one thread, never
                        concurrently, and it never shares instances with a live
                        realtime graph)
Transport       play, stop, locate, loop, punch; engine state, not document
Butler          disk read-ahead, record write-through
```

Clip fades (m5b-engine-clip-fades): for a clip of length `C` frames and the
clip offset `n = t - timelineStart` in `[0, C)`, the sample is `media *
(clipGain * g(n))` with `g(n) = in(n) * out(n)`, both in double and cast to float
once. `in(n) = curve(n / Lin)` for `n < Lin`, else 1; `out(n) = curve(m / Lout)`
with `m = C - 1 - n` for `m < Lout`, else 1; `curve(x) = x` for `linear` and
`sin(x * pi / 2)` for `equal_power`. So a fade in starts at silence and reaches
`curve((Lin - 1) / Lin)` on its last frame, a fade out mirrors it and ends on a
silent last frame, and outside both fades `g = 1` exactly, so those samples are
bit-identical to the unfaded render. One function (`graph::fadeGain`) computes it
for `ClipPlayerNode` (offline) and the butler (realtime), so both produce the
same float; it depends only on the clip offset, so locate and cycle wraps need no
state. A fade-only edit changes the track's stream key, so the stream is rebuilt.

Clip mute (m6a-engine-clip-mute): a muted clip is left out of the clip player
(`compileDocument`) and of the track's disk stream (`compileWith` and
`streamKey`), before the media lookup, so a muted clip whose media is not loaded
raises no `media_missing`. `FlatClip.muted` carries the flag from `flattenClips`;
`documentEnd` still counts muted clips, so the default render length does not
change on mute and muted and unmuted renders have the same frame count. The
stream key therefore changes on mute and unmute: the track's stream is rebuilt
and the edit goes through the normal duck-and-swap recompile (a clip change other
than its lane is never a fader-only change), with no transport stop. Nothing changes in
`ClipPlayerNode`, `DiskStream` or the audio thread: a muted clip is absent from
them, so the realtime and offline renders null as before.

Take lanes (m6b-clip-lane): a clip's lane is not sound. It is not in `FlatClip`, so
neither the clip player nor the track's stream key sees it, and the order in which
overlapping clips are summed does not depend on it. During playback a revision
that changes nothing but lanes compiles no graph and sets no parameter
(`onlyFaderChanges` treats it like a notes edit): no duck, and the output is
bit-identical to the offline render before and after it.

MIDI playback (m6b-midi-graph, "MIDI"): `flattenMidi(document, track)` gives a
track's events as `{sample, status, data1, data2}`, and the compilers
(`compileDocument` and `compileWith`) build `MidiSourceNode` with it as the first node
of an instrument track's strip. The track's first slot is an ordinary `PluginNode`
given that source's event list: the two are joined by an audio edge, so the source
has run when the plugin reads its block. `PluginNode` merges the list with its
pending parameters and lanes into a preallocated one. `PreparedGraph::holdsMidi()`
tells the graph driver that a stop needs one more block.

Bounce and stems (m6c-bounce; decided by Fable, delegated by the maintainer,
2026-12-28, after the convention of channel batch export: a stem taken through the
master would not sum to the mix under a master insert): the `mix` output is the
graph's output (after the master inserts and master fader; no click, no
device-side SRC, no duck or rise). The stem of `track:<id>` or `bus:<id>` is that
channel's post-fader signal, the one its meter reads (after its inserts, its gain,
pan and mute, its VCA and the solo-silence rule), always stereo, taken before any
downstream bus or the master; a track's sends are not in its stem, the target bus's
stem carries them. Each output is shifted by the latency accumulated at its tap
(`PreparedGraph::outputLatency` of the meter; the mix by `totalLatency()`), and the
loop processes `frames` plus the largest shift, so output frame `i` of every output
is timeline sample `start + i` and stems line up with each other and with the mix.
All targets of one job come from one pass over the graph
(`PreparedGraph::nodeOutput` reads each tap after `process()`; no node is added to
the realtime graph). Offline equals realtime: the `mix` of a bounce is
bit-identical to `engine::renderOffline` of `sourceRevision` over the same range,
and to the realtime output of the same session on the manual device from the block
after the fade-in (ctest, the playback library and the engine process); a track's
stem is bit-identical to the `renderOffline` of the same document with every other
channel removed and the master at unity without inserts. A hosted plugin carries
its state from earlier playback into the bounce, so the bit-identity with a fresh
render holds for plugins whose output depends only on their input since the locate
(the test plugin, a pure delay). A track's `monitor` does not change a bounce, as it does not
change an offline render: offline (`ProcessContext::offline`) a `MonitorInputNode`
outputs the track's clips from the first frame whatever the mode, the arm or the
blend it carried from playback, and a compensation line behind it stores them all,
so a track on `input`, or on `auto` armed while stopped, bounces its clips into
the mix and its stem.

### siann-dsp (pure C++)

Built-in processors (EQ, dynamics, reverb, delay, utility), meters (peak, true
peak), loudness (EBU R128), FFT. Original code or permissively licensed.

Its first resident (m5b-engine-load-loudness) is `dsp::LoudnessMeter`, original
code with no third-party dependency: ITU-R BS.1770-4 K-weighting (two biquads whose
coefficients are derived per rate from the analogue prototype; at 48 kHz they equal
the table of BS.1770-4 Annex 1), 100 ms sub-blocks (`round(rate / 10)` frames),
momentary over 4 and short-term over 30 of them, and integrated loudness gated as in
EBU R128 (400 ms blocks with 75 % overlap, absolute gate -70 LUFS, relative gate
-10 LU) in bounded memory: a preallocated histogram of 0.01 LU bins from -70 to
+10 LUFS holding per bin a block count and an exact energy sum. `process()` never
allocates, locks or throws; EBU Tech 3341's signals are its conformance tests.

### siann-host: two targets, one interface

The interfaces below are defined in `siann-host-api`.

```text
<<interface>> AudioDevice   open(config) / close / setCallback; reports
                            input/output latency, sample rate, buffer size
<<interface>> MidiDevices   list the inputs {id, name}; create one by id
<<interface>> MidiDevice    open / close; timestamped input; lost (input only:
                            MIDI output to a device is later, not M6b)
<<interface>> PluginHost    scan, instantiate (async), capabilities, process,
                            params + metadata, state get/set (blob), latency,
                            tail, bus layout negotiation, bypass, editor
<<interface>> MediaReader   open, read frames, metadata
```

`siann-host-desktop` (JUCE):

- `JuceAudioDevice` (ASIO*, WASAPI, CoreAudio, ALSA, JACK).
- `JuceMidiDevices` and `JuceMidiDevice` (m6b-midi-input) over `juce::MidiInput`. The
  callback turns JUCE's time stamp (seconds on its millisecond counter) into
  steady-clock nanoseconds, the clock the graph driver reads. JUCE's device list
  notification, on the main thread, finds a lost device. The other implementation,
  `FakeMidiDevices` (`siann-host-fake`, in every build), delivers scripted events with
  their host times.
- `JucePluginHost` for VST3 and AU. LV2 through JUCE stays off (ADR-0018, Amendment 2).
- Plugin editor windows (needs `juce_gui_basics`).
- Owns process startup: the main thread runs the JUCE message loop.

`siann-host-headless` (no JUCE, no display):

- `AlsaAudioDevice` / `JackAudioDevice`, ALSA sequencer MIDI.
- `Lv2PluginHost` via lilv (ISC).

M7 amendments (m7-headless-host):

1. The build. `SIANN_WITH_HEADLESS` (the `headless` preset, Linux only) builds
   `siann-host-headless` and links it into siann-engine instead of the core-only
   device stubs. It is refused beside `SIANN_WITH_JUCE` and off Linux at configure
   time: one engine links one host target. No JUCE and no X11: `headless_link_test`
   fails on any X11, xcb, Wayland, GTK or JUCE library among the engine's run-time
   dependencies and on any `juce::` symbol in it. siann-cli is unchanged (its
   realtime commands still need JUCE).
2. Devices. `AlsaAudioDevice` opens a PCM by name (`ALSA/<pcm>`, the names
   `snd_device_name_hint` lists; `ALSA/` alone is `default`) for interleaved
   read/write, the session's rate where the PCM takes it, else its own (the
   engine's device-side SRC applies), float, S32 or S16 in that order. Its thread
   runs `SCHED_FIFO` where allowed and marks the callback realtime only; the
   blocking `snd_pcm_readi`/`writei` stay outside that mark. An xrun (`-EPIPE`,
   `-ESTRPIPE`) is recovered with `snd_pcm_recover` and the device runs on; any
   other error, or a failed recovery, stops it and reports it lost, after the
   last callback, on its own thread outside the realtime mark (the stop contract
   of every `AudioDevice`). `JackAudioDevice` (`JACK/<server>`, `JACK/default`)
   opens libjack at run time, so a board without JACK still starts; its process
   callback is the realtime callback and a server shutdown reports the device
   lost. `engine.devices` lists ALSA's PCMs and the default JACK server when one
   runs; nothing notifies on a change (as on Linux with JUCE).
3. MIDI. `AlsaMidiDevices` lists the sequencer ports that can be read and
   subscribed (`<client>:<port>`); a device subscribes its own port to one and
   turns note, key pressure, controller, program, channel pressure and pitch
   bend events into MIDI bytes with steady-clock time stamps. The source's port
   or client going away reports the device lost.
4. LV2. `Lv2PluginHost` keeps one lilv world per bundle, never one for all
   (amended 2026-12-28, review of m7-headless-host). lilv answers a plugin's
   `lv2:binary` from every statement its world holds, whichever bundle made it, and
   lets a bundle replace a plugin an earlier one declared; in one shared world an
   unapproved bundle in `LV2_PATH` or a `--plugin-dir` could name the library that
   loads for an approved plugin, against item 21 (the approved install's path
   decides what code loads). So `scan` and `scanPath` read each bundle into a world
   of its own and drop it, and `instantiate` reads the approved bundle, alone, into
   a new world the instance keeps (no LV2 specification bundle is needed in it: the
   host asks only for what the bundle's own Turtle states). Before the plugin is
   opened, the library lilv would open (`lilv_plugin_get_library_uri`) is resolved,
   links included, and refused (`plugin_load_failed`) unless it is a file inside the
   bundle's directory that `model::pluginPathRefusal` lets through. The engine gives
   the host that refusal over its session (`setPathRefusal`): a refused bundle
   (inside the session's bundle, on a share) is skipped by `scan` before its Turtle
   is read (without item 21's diagnostic, which the engine writes for a refused path
   a scan lists), and is `plugin_load_failed` for `scanPath` and `instantiate`. The host
   lists `LV2_PATH`'s directories itself (else `~/.lv2:/usr/local/lib/lv2:/usr/lib/lv2`),
   a directory that is a bundle or each bundle directly inside it, and never calls
   `lilv_world_load_all`. `scan` reads each bundle's
   Turtle and runs no plugin code, and lists every plugin of every bundle with its
   URI as uid (amendment 6); `scanPath` lists every plugin of a bundle. Features: `urid:map`,
   `urid:unmap`, `options:options` (sample rate, block lengths, sequence size)
   and `buf-size:boundedBlockLength`; a plugin that requires another feature, an
   option outside those, a port kind the host cannot connect, or more than 31
   audio channels a way is `plugin_load_failed`. Control input ports are the
   parameters (normalized over the port's range; ids are port symbols), control
   outputs are read-only parameters; a `lv2:reportsLatency` port is the latency,
   reported through the event sink when it changes. MIDI goes in and out as atom
   sequences of `midi:MidiEvent`, at their offsets; the output counts its sysex
   and, past 2048 events, an overflow. State is the control inputs and the
   plugin's POD properties (`state:interface`), in SIANN's envelope. `setState`
   checks the control values as a caller's (a blob is a file of the session): one
   that is not finite is `bad_state` and changes nothing, one outside its port's
   `[lv2:minimum, lv2:maximum]` is clamped to it, as `setParameter` clamps. No editor:
   `openEditor` is `editor_failed`. Threading: `instantiate`, `scanPath`,
   `getState`, `setState` and `setParameter` are the main thread's; `run()` is
   the audio thread's and takes no lock and allocates nothing (all buffers are
   made at instantiation). `getState`, `setState` and `setEventSink` hold
   `process()` out (a block in flight finishes first; later ones pass input
   through and owe their note-offs). `getState` too, unlike CLAP's: LV2's
   `state:interface` is in the instantiation threading class, so its `save` must
   not run beside `run()`, and a save during playback passes blocks through dry
   for as long as each LV2 instance's save takes (`lv2_plugin_host_test` "LV2
   getState holds process() out: a block during a save passes its input through
   dry"). A latency change follows `setParameter` by
   its return: while blocks are coming a block reports it, otherwise a silent
   block run under a pause does.
5. Errors. The headless build answers `no_plugin_host` for `vst3` and `au` and
   hosts `clap` and `lv2` (`features.plugins.formats`); the core-only build also
   answers `no_plugin_host` for `lv2`. `no_audio_backend` stays the core-only
   build's answer: the headless build opens real devices and answers `no_device` or
   `device_open_failed`.
6. The registry's key for LV2 (2026-12-28, review of m7-headless-host). Item 21
   keys an install by `{format, path}`, and an LV2 path is a bundle directory that
   usually holds several plugins, so that key let one plugin of a bundle be approved
   at a time. An LV2 install is keyed by `{path, plugin URI}`: each plugin of a
   bundle is an install of its own, listed by `plugin.registry` once each, approved
   and loaded independently (`host::PluginRegistry::keyedByUid`; the other formats
   keep `{format, path}`, a library of several plugins there being one install
   approved as one plugin at a time). `scan` gives each LV2 plugin's URI, which the
   Turtle states without running code, so an LV2 entry has its `uid` before it is
   approved. `plugin.approve {format: "lv2", path, uid}` names the plugin; without a
   `uid` it means the bundle's plugin when the bundle holds one and is
   `invalid_params` naming the uids when it holds several, and a `uid` the bundle
   does not hold is `plugin_not_found`. Approving reads the bundle again
   (`scanPath`, Turtle only) and fails as any probe does when the plugin is no
   longer there. `plugin.instantiate` with an LV2 `path` takes the `uid` to choose
   among the bundle's installs the same way (`plugin_not_registered` naming the
   ambiguity without one), and a slot resolves by `{format, uid}` as before, its
   path choosing among bundles that hold the same plugin. The registry file keeps
   an LV2 install under its `uid`, approved ones only (an unapproved one says
   nothing the scan does not). The key is the maintainer's; that an LV2 install has
   its uid from the scan on and that an approval reads the bundle again were decided
   by Fable, delegated by the maintainer, 2026-12-28.

Shared by both targets:

- `ClapPluginHost` via the CLAP SDK. CLAP is the only format available in both
  builds, so it is implemented first in M4. CLAP does not require a pause for
  `getState`: `state.save` is a main-thread call that may run while the plugin
  processes, and a value set just before reaches the plugin by its next `process`.
  `ClapPluginHost::getState` never pauses while blocks are coming, so a save during
  playback passes no block dry. A value set just before it still lands in the blob:
  while blocks are coming, `getState` waits for a block to take the value and for
  that block to finish (about one block period); when none is coming, it runs
  `params.flush` under a pause, which then holds out no block. Whether blocks are
  coming is the driver's word: the one that calls `process` says
  `PluginInstance::setBlocksComing(true)` when its callback source starts and
  `false` once it has stopped, so a stalled callback (an xrun, a debugger) waits
  rather than pauses. Told nothing, the host guesses from the last block that
  reached the plugin: blocks count as coming while it is within 50 ms or four block
  periods, whichever is longer, and a stall past that can see one block pass dry
  while a flush runs. A block that comes but does not reach the plugin (it has not
  started processing) leaves the value to the flush.
  A block carries the caller's parameter events, up to 1024 beyond one per
  parameter; past that, the newest value of each parameter left over is delivered
  at offset 0 of the next block, and is what `getParameter` reads meanwhile.
- CLAP editors (m5-clap-editor-window, decided 2026-11-10 with the feature): the
  gui extension embeds into a top-level window that a
  `host::EditorWindowFactory` (`siann-host-api`, header-only, main thread only)
  creates. `ClapPluginHost` takes the factory at construction:
  `siann-host-desktop` supplies `JuceEditorWindowFactory`, a
  `juce::DocumentWindow` with a native title bar (owned by `--owner-window`
  through `GWLP_HWNDPARENT` on Windows, floating with FullScreenAuxiliary on
  macOS, a plain X11 window on Linux, as the JUCE editors are), and
  `siann-host-headless` supplies none. `capabilities().editor` and `hasEditor` are
  true only with a factory and a gui extension that supports the platform API
  (`win32`, `cocoa`, `x11`), embedded, not floating. `openEditor` runs `create`,
  `set_parent`, `get_size` (which sizes the window) and `show`; `closeEditor` runs
  `hide` and `destroy`; `request_resize` and `resize_hints_changed` resize the
  window. Without a factory `openEditor` throws `editor_failed`.
- `MediaReader` via dr_libs / libFLAC etc. (not JUCE), so media reading is identical
  everywhere.

`PluginHost` contract:

- The core passes SIANN-owned buffer views (`float* const* channels, int frames`)
  and SIANN event lists; adapters wrap the audio without copying.
- Every host delivers a block's MIDI events at their offsets to an instance that
  reports `midiInput` (m6b-midi-graph), and to no other. JUCE formats get them in the
  `juce::MidiBuffer` of `processBlock`. CLAP gets `CLAP_EVENT_MIDI` on note port 0 when
  that port takes the MIDI dialect (or MIDI MPE), else note on and off events of the
  CLAP dialect, the other messages being dropped; a plugin whose port 0 takes neither
  reports no `midiInput`. An event outside the block is delivered at its nearest
  sample. While an instance is held out of processing (a `setState`, a CLAP restart)
  its events are lost with the block, except the note-offs: the host remembers their
  keys and sends them at offset 0 of the next block the plugin processes, so a note
  that ended meanwhile does not hang.
- Each method states its thread: `process` on the audio thread or the offline render
  thread, never both at once; `instantiate`,
  `setState`, `openEditor` on the main thread; `getState` on the main thread with
  processing paused where the format requires it; `setBlocksComing` on the main
  thread, from the driver that calls `process` (when its callback source starts and
  after it stops; a format that never waits for a block ignores it).
- An instance has at most 31 channels in or out (`maxPluginChannels`:
  `juce::AudioBuffer` keeps up to 31 channel pointers without allocating, and
  `ClapPluginHost` applies the same limit so both hosts behave alike);
  `instantiate` fails with `plugin_load_failed` above it, after
  `releaseResources` (m4-juce-formats, decided 2026-11-08).
- Plugin-originated events (parameter edits from editors, latency changes, restart
  requests) arrive on arbitrary threads and go into `pluginEventAny`.
- The interface is message-shaped and never exposes raw pointers into plugin
  internals, so a later out-of-process worker (shared-memory audio ring, messages for
  params and state) can implement it without changing callers.
- m6c-sidechain: the instance takes the block's key as a second input view
  (`processWithKey(input, key, output, events)`; the key is empty when the slot
  has none, and `process` is the no-key form) and reports the channel count of
  its sidechain port (`sidechainChannels()`, 0 without one); CLAP maps the key to
  its second audio input port, JUCE's formats to the channels of the second input
  bus. JUCE's formats enable that bus only while the slot is keyed: the owner of
  the instance (the instance table before each compile, a render's instance set
  when it loads) calls `PluginControl::setSidechainEnabled(keyed)` with whether
  the slot names a source, and the host enables the bus for a keyed slot and
  puts it back as the plugin had it at load when the key goes. An unkeyed slot
  therefore runs the plugin with the buses it had before sidechains existed: a
  VST3 that listens to its aux bus whenever the bus is active is not keyed by
  silence. (The branch first enabled the bus at load for every plugin; changed
  before landing, 2026-12-28.) The change re-prepares the plugin on the main
  thread with no block inside it, like `setState`: a block in flight finishes,
  later ones pass their input through until it returns, the plugin's delay
  lines start empty, and latency and tail are read again; the held-out block
  reads none of the channel layout being changed. `sidechainChannels()` is 0
  while the bus is disabled. The `sidechain` capability says the port is
  usable: for CLAP the second audio input port exists; for JUCE's formats the
  second input bus is enabled with channels, or the plugin let the host enable
  it with at least one channel, within the channel limit, when the host tried
  at load (before `prepareToPlay`, the bus disabled again afterwards). A plugin
  that lists a second input bus and refuses to enable it reports no capability,
  no channels, and gets no key. Mapping is by
  port, never by flat channel index, so a mono track in front of a stereo main
  port does not shift the key: the main view fills the first port channel for
  channel, the key fills the second (a mono port takes the mean of left and
  right), further channels and further ports get silence. No lock, allocation or
  copy beyond the scratch already preallocated. The CLAP test plugin's
  `sidechain` layout and the desktop test plugin's `sidechain` layout each output
  main minus key (before the delay), so each adapter has a null test; both have a
  `sidechainMono` layout for the mean. The desktop test plugin also has
  `sidechainExternal` (while its bus is enabled it outputs the key alone: the
  test that an unkeyed slot still hears its main input) and `sidechainRefused`
  (the bus is listed and never enabled).
- Capability flags per instance (sample-accurate params, MIDI in/out, sidechain,
  variable latency, editor) are reported to the command layer and to agents. Where
  (m4-juce-formats, decided 2026-11-08): `engine.capabilities` carries the host's
  formats and the flag names, and the `plugin.instantiate` result and
  `engine.status`'s `plugins[]` carry each loaded instance's six booleans
  (Protocol v0 items 14, 18 and 19). They are facts about the loaded instance,
  not user intent, so the document never stores them and no state migration
  follows.
- `scan(extraDirectories)` lists the format's standard locations and the given
  directories, still without running plugin code. Which installs may load is not
  the host's decision: the engine resolves every descriptor through
  `host::PluginRegistry`, a header-only value type in `siann-host-api` (installs
  keyed by `{format, path}`, each `{uid, name, approved}`; Protocol v0 item 21),
  and hands `instantiate` the approved install's path, never a path a document
  names (m5-plugin-registry).

#### Hostile test plugin

Decided by Fable, delegated by the maintainer, 2026-11-08 (m4-hostile-plugin).
`siann_hostile_plugin` (`native/libs/host_clap/hostile_plugin/`) is a second CLAP
built beside `siann_test_plugin` in every preset, never installed, loaded by the
hosting tests from its build path (`SIANN_HOSTILE_PLUGIN_CLAP`). It is a stereo
pass-through whose behaviours are off-by-default stepped parameters, so a default
instance is harmless and `siann_test_plugin` stays the clean reference. The
behaviours, and the host's outcome for each, checked by `siann_host_clap_tests`
with `process()` on a realtime-marked thread:

1. `allocate`: `process()` allocates and frees every block. The block completes
   with the plugin's output; a shipped engine neither aborts nor notices. The
   allocation is the plugin's, outside SIANN's guarantee ("Realtime rules and
   enforcement"). The allocation guard counts it only where the plugin's `operator
   new` resolves to the test executable's (Linux), so the tests assert nothing
   about that count for this behaviour; RTSan does see it, so the hostile blocks
   run under `ScopedRealtimeSanitizerDisabler` with the reason in a comment.
2. `throwProcess`, `throwActivate`, `throwLoad`, `throwSave`, `throwMainThread`: a
   C++ exception out of `process()` on the audio thread, or out of `activate`,
   `state.load`, `state.save` or `on_main_thread` on the main thread. The host
   catches it at the boundary of every plugin call (`catch (...)`): SIANN throws
   nothing, the plugin did, and the table-based unwind costs nothing on the path
   with no throw. Out of `process()` the block's output is cleared and the
   instance is *failed*; out of `instantiate` the error is `plugin_load_failed`;
   out of `setState`, `bad_state` and the instance is failed (its parameters are
   unknown); out of `getState`, `bad_state`; out of a restart or `on_main_thread`
   inside `runMainThreadCallbacks`, the instance is failed. A failed instance
   passes its input through from its next block, like a paused one; reports
   `PluginEvent::Kind::failed` once through the sink (a new kind, plain data for
   `pluginEventAny`); answers `getState` and `setState` with `plugin_failed`;
   stores a `setParameter` that nothing delivers; keeps `latencyFrames()` and
   `tailFrames()` at their last values; and is replaced, never revived (the
   command layer instantiates again). This catch is the one handler on the audio
   thread, and it ends with worker processes like the ADR-0018 exception.
3. `latencyFlap`: from inside `process()` the plugin calls `latency.changed` (a
   main-thread call made from the audio thread) and every `activate` reports a
   different latency. `latency.changed` on any thread only sets the restart flag
   and wakes (atomics); the restart runs on the main thread under the pause; each
   restart whose latency differs reports `latencyChanged`; input passes through
   between deactivate and activate; a `latency.changed` inside `activate` is read
   after it, never recursed into. Nothing of SIANN's limits a plugin that asks on
   every block: each restart costs one pause, the engine survives it, and the
   restarts stop when the plugin stops asking.
4. `sleep`: `process()` sleeps 50 ms. A late block. The host's waits for the block
   in flight (`ProcessingPause` in `setState` and a restart, `getState`'s wait for
   a block) wait that long and return; nothing of SIANN's times out or stops the
   device; in a `GraphDriver` callback the driver's `CallbackTimer` counts the xrun
   (m4-plugin-node's test).
5. `callbacksAudio` and `callbacksMain`: from `process()` the plugin calls
   `params.rescan(VALUES)`, `tail.changed`, `latency.changed`,
   `params.request_flush`, `request_restart`, `request_callback` and
   `state.mark_dirty`; from inside `params.get_info`, `params.get_value`, `activate`
   and `state.load` it calls `params.rescan(ALL)` and `request_restart`. Every host
   callback is atomics plus a wake on any thread and takes effect at the next
   `runMainThreadCallbacks`: a `rescan` from a thread other than the main thread
   marks the values stale and the main thread reads them (the host never calls
   `params.get_value` on the caller's thread); a callback made from inside a
   host -> plugin call is honoured after that call returns, never inside it (a
   rescan inside `get_info` does not re-enter the parameter table's rebuild; a
   `request_restart` inside `activate` schedules one more restart). The audio
   thread never waits.
6. `crash`: when the parameter turns on, in `process()` at its event or in
   `params.flush` when no block is coming, the plugin ends the process with
   `std::abort()`: exit code 3 on Windows, SIGABRT elsewhere. It turns off no
   crash dialog itself; that is the host's job (the engine's `main()`, "Process
   model", Crash), and a host that leaves them on gets the CRT's "abort() has
   been called" box or a WER fast-fail instead of exit code 3. On Windows it first
   writes one line to stderr with `GetErrorMode()` and the CRT's abort flags as
   they were when its entry was initialized (`siann_hostile_plugin: crash; at load
   errorMode 0x<hex> abortBehavior 0x<hex>`), so the engine launch tests check
   that `main()` turned the dialogs off before the plugin loaded. The plugin links
   the shared CRT in every preset (`MSVC_RUNTIME_LIBRARY` `MultiThreaded[Debug]DLL`,
   also in the static-CRT `desktop-release`), so those flags are the Universal
   CRT's, which an engine with either CRT turns off ("Process model", Crash). The parameter is reached through the live path only
   (`plugin.set_parameter`, Protocol v0 item 20); the plugin leaves it out of
   `state.save` and ignores it in `state.load`, so a restored blob never crashes
   again and the relaunched engine plays the recovered session. Nothing in the
   process catches it; a crash leaves the host with no instance to fail, and the
   shell's restart and the session's recovery are m4-crash-recovery's
   ("Production-level criteria": plugin crash during playback).

### siann-io

- Session bundle format (see "Session bundle").
- Media pool, blob store, peak cache.
- DAWproject import/export (continuing ADR-0015).
- Media decoding: dr_libs (WAV, FLAC, MP3), libvorbis/libogg; AAC/ALAC later.

### siann-protocol

```text
ProtocolServer   HTTP + WebSocket
EventStream      JSON events with revision numbers; binary frames for meters
                 and playhead; peak pyramids over HTTP (Protocol v0 item 23)
McpAdapter       MCP (JSON-RPC) tools mapped onto the command registry and the
                 protocol methods (Protocol v0 items 14 and 15):
                 list_commands, describe_capabilities, inspect_session,
                 submit_plan, plan_status, approve_plan, reject_plan,
                 apply_plan, rollback_plan, propose_plan, audition,
                 audition_plan, audition_take,
                 merge_proposal, discard_proposal, execute, job_status, render,
                 open_session, save_session, the transport, device, recording
                 and project tools, list_plans, preview_plan, undo, redo
                 (docs/schemas/protocol-mcp-v0.md has the table)
AuditionPort     the server's way to the auditioner (below)
```

Audition through the protocol needs the playback engine, which siann-protocol does
not link (protocol links session, realtime and engine; playback sits above the
engine). The server reaches it through an `AuditionPort` interface in
`ServerOptions` (`audition(branch)`, hear main, `heard()`, `merge`, `discard`,
`preview(plan, steps)` and `previewed()` (m5c-engine-audition-ticked),
`take(trackId, lane)` and `taken()` (take audition, item 47), plus the
commit and plan-store notifications the auditioner follows), implemented by the engine
host over `playback::Auditioner`. `proposal.merge` and `proposal.discard` go
through the port when one is present, so the sound follows (the m3-audition
decision: merges and discards go through the auditioner), and to the session
directly otherwise. Without a port `audition.hear` is `audition_unavailable`.
Branch commits and merges publish `proposal.changed {branch, revision, changedIds}`
and `proposal.closed {branch, merged, revision?}` events; main's `session.changed`
is unchanged (`docs/schemas/protocol-events-v1.md`).

Every protocol method is an MCP tool or has an entry with its reason in
`kNotMcp`, the table beside the tool table in `mcp_adapter.cpp`
(m5b-protocol-parity); the native `protocol_parity_test` and the Node
`test/protocol-parity.test.js` enforce it, and the Node test also holds the
methods against the protocol docs and the app's capabilities fixture: every
method has a section or row there, and every dotted name a doc heading or
`Method` column uses is a method or an event (a name only in prose is not
checked). A method
is documented by a section or a table row of its own in a
`docs/schemas/protocol-*.md`; its row in the MCP tool table does not count, as
it carries no params, result or errors, and neither does a heading that only
adds a side detail (the core session, command, capability, plan, proposal,
audition and job methods, `engine.capabilities` and `render.start` among them,
are in `docs/schemas/protocol-core-v0.md`).

Consistency rules:

- Every mutating request carries `sessionId`, an idempotency `requestId`, and an
  optional `expectedRevision`. Duplicate `requestId` returns the original response.
- Every request gets exactly one response with its `requestId`; errors carry a
  stable `code`.
- Events carry a monotonically increasing sequence number and the revision. A client
  detecting a gap calls `session.sync`, receives a full read model at a revision, and
  continues from there. Large sessions sync in chunks; changes are sent as deltas
  (`session.changed {revision, changedIds}` plus on-demand fetch).
- Channels are separated by priority: commands and events (reliable, ordered);
  gestures (parameter channel, latest wins per target); meters and playhead (binary,
  latest wins, dropped when the socket is congested). Meters never queue behind
  commands. M5 (m5-mixer): the protocol has one command socket, and `gesture.update`
  rides it as an ordinary request, reliable and ordered with commands through the
  request inbox and the command thread (a full inbox answers `queue_full`); nothing
  is coalesced per target on the server. Latest wins is the client's coalescing, at
  most one `gesture.update` in flight per target (`docs/schemas/protocol-gestures-v0.md`,
  "Client rules"). A separate priority lane for gestures is a follow-up ("Gestures",
  M5 amendments).
- Playhead position is sent with engine timestamps; the UI interpolates.
- The UI is optimistic only for continuous gestures; structural edits wait for the
  engine's revision.

Security rules:

- Default bind `127.0.0.1` with a random per-launch token.
- Browser WebSockets cannot set headers, so the token is sent in the first message
  (authentication handshake) before any other request is accepted.
- Electron loads the UI from a custom scheme; its Origin may be `null`, so Origin
  checks use an explicit allow list including the app scheme, and the token is
  required regardless.
- LAN mode is an explicit opt-in: token plus Origin allow list plus TLS (self-signed
  certificate with pairing in v1) and a permission scope per client (read-only,
  operate, approve). What each of these is in v1 is in the M7 amendments
  (m7-lan-mode) below.
- MCP clients default to the "propose" scope: they can submit plans but not approve
  them unless the user grants that scope.

Scopes v0 (decided with m3-mcp). v0 has two MCP scopes: `propose` (the MCP
default) and `trusted` (the "approve" scope above; read-only and operate stay with
LAN mode). A tool that changes main's document or the served session needs
`trusted`: `approve_plan`, `apply_plan`, `execute` (`command.execute`), `undo` and
`redo` (`session.undo`, `session.redo`, m5b-protocol-parity), `merge_proposal`,
`rollback_plan`, `open_session`; `audition_plan` (`audition.preview`, item 45)
is `trusted` too, because hearing a plan before approval is the reviewer's act,
as approval is. Everything else is `propose`: `list_commands`,
`describe_capabilities`, `inspect_session`, `submit_plan`, `plan_status`,
`list_plans`, `preview_plan` (both read only, m5b-protocol-parity),
`reject_plan`, `propose_plan` (a branch; main is unchanged), `audition`,
`audition_take` (`audition.take`, item 47: what is heard, nothing else),
`discard_proposal`, `render`, `job_status`, `save_session`. In M3 the scope is set
by the launcher (`ServerOptions::mcpScope`; the `siann-engine` executable
(native/apps/engine, m0-electron-shell) takes `--mcp-trusted`); the
per-client grant in the UI arrives with M5. A denied tool call answers
`scope_denied` (a stable code), executes nothing and is not cached, so it can be
retried with the same id once the scope is granted. Note for the maintainer:
`propose_plan` and `audition` under `propose` let an agent change what the user
hears without changing main; if that is unwanted, flip them to `trusted` (one row
of the tool table in `docs/schemas/protocol-mcp-v0.md`).

Trust model between agents (security fix after m5b-protocol-parity; decided by
the main session, 2026-11-18). One served session can have several agents (item
29), and they are not trusted with each other's work. Reading is across agents on
purpose: `inspect_session` already shows the propose caller the whole session, and
agents that work on one session coordinate by seeing each other's proposals, so
`list_plans`, `plan_status` and `preview_plan` return every plan whoever its
`actor` is. Changing a plan's lifecycle is its actor's: under `propose`,
`reject_plan` rejects only a plan this agent's submission stored (an identical
resubmission by another agent does not make it the actor; a partial approval's
sub-plan keeps its parent's agent), and `discard_proposal` discards only a branch
this agent proposed or the proposal of a plan it is the actor of. Anything else,
a UI-submitted plan included, is `not_plan_actor` (a stable code), after the
`not_found` check, and changes nothing. The command thread checks it with the
agent id of the request's MCP session (not the sanitised `actor.name`, which two
agents can share), from a server-side record of which agent stored each plan and
proposed each branch, cleared when another session is served. A `trusted` MCP
credential and the UI keep full reach. `propose_plan` (of a plan the user approved,
whose agent can still discard the branch) and `audition` (what the user hears, like
`play`) are not limited to the actor. The rule and its edge cases are in
`docs/schemas/protocol-mcp-v0.md`, "Trust model".

Credential-bound methods (m5b-engine-agent-requests, item 32). Two kinds of
method belong to one credential whatever the scope: the user's side of an agent
request, `agent.request`, `agent.cancel_request` and `agent.requests`, is UI-only
(no MCP tool maps it, so a `tools/call` naming it is the unknown tool `-32602`,
and the server answers `scope_denied` to an MCP credential, `propose` or
`trusted`, should one reach it), and the agent's side, `agent.next_request` (`next_request`) and
`agent.answer_request` (`answer_request`), is MCP-only and `propose` (the UI token
gets `scope_denied`, since only an MCP session is an agent). Both refusals execute
nothing and are not cached, like every `scope_denied`.

The scope is tied to a credential and enforced by the server, so it cannot be
side-stepped (m3-mcp, fix round 1). The server holds two per-launch secrets, made
the same way (item 7) and never equal: the UI token (`ProtocolServer::token()`),
which authenticates the WebSocket, the realtime path and plain HTTP, and the MCP
token (`ProtocolServer::mcpToken()`), which authenticates `POST /v0/mcp` only and
carries `ServerOptions::mcpScope`. Neither opens the other's routes: the UI token
on `/v0/mcp` is 401, the MCP token in a WebSocket auth frame is `invalid_token`.
The launcher hands the UI token to the UI and only the MCP token to agents, so a
`propose` agent has no way to send `plan.approve` over the WebSocket. The command
thread checks every MCP request's method against the scope its credential carries
(a method no tool maps is denied), not the adapter. The UI is the user acting and
is not scoped in v0; LAN mode's per-client scopes extend scoping to LAN clients and
leave this split as it is (M7 amendments (m7-lan-mode), 5, which withdraws the
earlier wording "replace this split").
Maintainer decision recorded here: a separate MCP credential was chosen over
scoping the one shared token, because a shared token gives the WebSocket path the
same reach as the agent. If you would rather scope the WebSocket instead, this
paragraph and `docs/schemas/protocol-mcp-v0.md`, Transport, change together.

M7 amendments (m7-lan-mode). Decided by Fable, delegated by the maintainer,
2026-12-29, when the plan phase of `m7-lan-mode` stopped on them; that line covers
every item below, and the maintainer may overrule any of them. `m7-lan-mode` built
them as written: the LAN listener, its certificate, pairing, client tokens and
scopes in siann-protocol (`lan_*.cpp`, `tls.cpp`), the flags and the ready line's
`lan` in siann-engine, the served bundle `app/dist/lan` and the renderer's plain-tab
fallback with its pairing screen in `app/`. One check is defensive only: no MCP tool
reaches a `lan.*` method (they are in `kNotMcp`), so an MCP credential's
`scope_denied` for them is held by a protocol test of the scope check and by the
parity tests, not by a call through `/v0/mcp`. They say what "LAN mode" in the
Security rules means in v1. The wire details
(flags, routes, bodies, codes, the scope of every method) are in
`docs/schemas/protocol-lan-v0.md`, which this list does not repeat; the TLS library
is ADR-0020.

1. Opt-in. LAN mode exists only with `siann-engine --lan`, which also needs
   `--lan-state <dir>` (the certificate, its key and the paired clients; never
   inside the session bundle). Without `--lan` there is no second listener, no
   certificate, no LAN route, and the ready line is byte for byte item 17's.
   `--host` names the loopback listener and takes a loopback address only: any other
   value is the launch error `host_not_loopback`, with or without `--lan`, so no
   flag binds the plain listener to the network. Every build links the TLS library
   (ADR-0020), so there is no "build without TLS" error. The Electron shell does not
   pass `--lan` in M7; a switch in the app is a later feature.
2. Two listeners, two sets of credentials. The loopback listener is unchanged:
   `127.0.0.1`, plain `ws://` and `http://`, the UI token, the MCP token with its
   `propose` and `trusted` scopes, `/v0/mcp`, the allow list `siann://app`. `--lan`
   adds a second listener on `--lan-host` (default `0.0.0.0`) that speaks TLS only.
   It accepts LAN client tokens only: the UI token and the MCP token are refused
   there as an unknown token is, `/v0/mcp` does not exist there, and the loopback
   listener accepts no LAN client token. A secret that leaves the machine in a ready
   line or a log therefore opens nothing from the network.
3. Certificate: the first of the two alternatives. The engine generates one
   self-signed certificate (ECDSA P-256; the host name, `<host name>.local` and the
   bound interfaces' addresses as subject alternative names; 397 days) at the first
   `--lan` launch and keeps it in `--lan-state`, the key readable by its owner only.
   It serves the UI bundle and the WebSocket from one https origin, so the browser's
   one exception covers `wss://` too, and prints the certificate's SHA-256
   fingerprint in the ready line for the user to compare. Pairing does not install a
   local CA, and nothing in the product, the tests or CI adds anything to a trust
   store; a local CA is a later feature with its own decision. What v1 does not
   defend: a user who accepts a certificate without comparing the fingerprint can
   pair through a machine in the middle. The pairing code does not close that, and a
   browser gives a page no way to see the certificate it was served over.
4. Pairing. A browser becomes a client by posting a pairing code to `POST /v0/pair`
   and receives a token and a scope. A code is 40 random bits shown as `XXXX-XXXX`,
   single-use, valid for 300 seconds on the server's injected clock, void after 5
   failed attempts whoever made them, and pairing requests are limited to 10 a
   minute over all peers (`rate_limited`); every failure is the one answer
   `pairing_failed`. One code is outstanding at a time. The engine prints a bootstrap
   code for the scope `approve` in the ready line only while no paired client holds
   `approve`; every other code is made by a credential that holds `approve` (the UI
   token, or a LAN client with that scope) through `lan.pairing_start`, which fixes
   the new client's scope. A client token is 32 random bytes; the server stores its
   SHA-256 only, outside the session bundle, compares in constant time, expires a
   token unused for 90 days, and lists and revokes clients (`lan.clients`,
   `lan.revoke`). At most 16 clients are paired. The browser keeps its token in
   `localStorage` and sends it in the auth frame; there is no cookie, so no other
   origin has a credential to ride on. Codes and tokens come from the TLS library's
   random generator, not from item 7's.
5. Scopes. A LAN client has one of `read_only`, `operate` and `approve`, each
   containing the one before, fixed at pairing. The Security rules' "permission scope
   per client" is this, and the sentence of Scopes v0 that LAN mode's scopes
   "replace this split" is withdrawn: they extend scoping to LAN clients, and the UI
   token (unscoped, the user at the machine) and the MCP token (`propose`,
   `trusted`) behave as before. The command thread checks every request of a LAN
   credential against a table with a row for every served method, beside the MCP
   check; a denied request is `scope_denied`, executes nothing and is not cached.
   - `read_only`: queries, replication, the event stream, meters and peaks.
   - `operate`: transport, audition, gestures, and the plan author's verbs (submit,
     propose, reject and discard its own, by the `not_plan_actor` rule keyed on the
     client). A gesture's one undoable revision is the only way `operate` changes
     main's document. Like an MCP `propose` credential it cannot start a recording
     or end one (item 28).
   - `approve`: what decides for the session (approve, apply, roll back, merge,
     `command.execute`, undo and redo, save, render and bounce, recording, devices,
     plugin approval) and the `lan.*` methods.
   - No LAN credential, `approve` included, reaches the methods that take a path on
     the engine's machine or open a window on its desktop (`session.open`,
     `session.create`, `media.import`, the plugin editor and control panel methods):
     a browser has no file dialog and no window there. A board serves the bundle it
     was launched with; opening and importing from a browser wait for a feature that
     confines them to a directory.
   - No client can raise its own scope: no method sets a scope, a code's scope is
     chosen by its maker, and only `approve` makes codes. Changing a client's scope
     is revoking it and pairing again. A method with no row is denied below
     `approve`, and `protocol_parity_test` fails until every method has a row.
   - The `lan.*` methods are never MCP tools (`kNotMcp`): an agent does not decide
     who controls the engine from the network.
6. Served UI. With `--ui-dir <dir>` the LAN listener serves the built LAN bundle at
   `/` without a credential (it has to load before pairing): `GET` and `HEAD` only,
   a fixed table of content types, no listing, and no path that leaves the directory
   through `..`, an encoding or a link. A request whose `Host` is not one of the
   certificate's names with the listener's port (on port 443 also without it,
   item 9) is 421 (DNS rebinding), and an
   `Origin` that is not one of those https origins is 403; there is no flag for
   extra origins in v0. The engine sends the content security policy as a header:
   the renderer's policy with `connect-src 'self'` and the engine's own `wss://`
   origin, plus `frame-ancestors 'none'`. The LAN bundle's `index.html` carries no
   policy of its own, because the Electron copy's names `127.0.0.1` ("Process
   model", Permissions) and would forbid the same-origin socket.
7. The renderer without `window.siann`. `index.tsx` stays the only file that touches
   the bridge. In a plain https tab it takes the page's own origin as the endpoint
   and the stored client token as the credential, and shows a pairing screen (the
   code and a device name) when it has none or the engine answers `invalid_token`.
   The screen is built from the shared dialog rules (UI redesign 11.2) and adds no
   token and no CSS rule. The auth reply tells a LAN client its scope, and the
   client hides what the scope denies as it does for a reduced capabilities
   fixture (it reads the `lan` member of `engine.capabilities`, which repeats the
   auth reply's, and drops the methods its copy of the scope table does not
   grant); the server's check is what holds. A panel that lists, pairs and revokes
   devices is not part of `m7-lan-mode`: it needs a mockup first.
8. Tests. A test that needs TLS lets the engine or the test generate its
   certificate in a temporary directory at run time; no certificate and no key is
   committed, and a Node test fails on private key material in a tracked file.
   Browser tests accept the certificate through the test runner's own switch
   (`ignoreHTTPSErrors`), never through a trust store. Expiry, the attempt limit and
   the rate limit run on the injected clock with no sleep. Accepting the
   certificate in a real browser on another device is checked by hand on the
   maintainer's board (the `board` gate).
9. Tightened at landing (2026-12-29), after the workflow's open finding and a
   security review of the branch; `docs/schemas/protocol-lan-v0.md` carries each
   in its section.
   - Port 443: a browser leaves https's default port out of `Host` and `Origin`,
     so on 443, and only there, the certificate's names are accepted with and
     without the port (item 6 said "with the listener's port", which refused
     every browser on 443).
   - Revocation holds against what is in flight: the command thread looks the
     client up for every request (`invalid_token` when it is gone), a removed
     client's sockets lose their authentication and subscriptions before the
     close completes, and a token accepted while its client is being revoked
     gets no connection.
   - A pairing code does not outlive the LAN client that made it.
   - The TLS listener bounds a request before reading it: 8 KiB of request line
     and headers, 1 KiB of `Content-Length`, and a body for `POST /v0/pair` only.
   - `--lan-state` is compared with the session bundle after both are resolved
     (links, case on Windows and macOS, the same directory under another name),
     and a path that cannot be resolved (a link without a target, `..` after a
     missing name) is refused. The resolved path is the one used, and the
     directory is compared again once it exists, before the key is written.
   - Before authentication a LAN WebSocket has 10 s to send a valid auth frame,
     and at most 8 are unauthenticated at a time (1008 for the socket past its
     deadline and for the ninth), so a peer that is not paired cannot hold the
     listener's 32 connections. The deadline runs on the server's steady clock
     and is checked when a socket opens, when its frame arrives, where it is
     registered, and on every pump.

Protocol v0 (decided 2026-11-04 with m3-protocol-server; refines the rules above,
contradicts none of them):

1. Every request, not only mutating ones, carries `sessionId` and `requestId`.
   `sessionId` is assigned by the server for the open session (`ses_<random hex>`,
   new on every open) and returned by the authentication reply. A request for
   another session gets `session_mismatch`.
2. Envelope. Request `{requestId, sessionId, method, params, expectedRevision?}`. Response
   `{requestId, ok: true, result}` or
   `{requestId, ok: false, error: {code, message, step?, data?}}`. `data` (m3-mcp)
   carries the structured details of `plan_stale` `{plan, changedEntities: [{ref,
   change}]}`, `rollback_conflict` `{entities}`, `branch_conflict` `{entities}`
   (`"<type>:<id>"` strings) and `audition_budget_exceeded` `{resource: "memory" |
   "cpu", needed, budget}` (decimal strings); it is absent for every other code.
   Authentication: the
   first text frame is `{type: "auth", token, events?, client?: {name}}`
   (`client.name`, m5b-engine-plan-metadata, names the UI client in the actor of
   the plans it submits, sanitised as "Plans" says; a malformed `client` is
   ignored, not refused); the reply is
   `{type: "auth", ok: true, sessionId, revision, documentHash}`, or
   `{type: "auth", ok: false, error: {code: "invalid_token"}}` followed by a close.
   Any other frame before authentication gets one `unauthenticated` error response
   and the socket is closed. Malformed JSON or a missing field gets `bad_request`,
   with the `requestId` echoed when it can be read and `null` otherwise.
   `expectedRevision`, when present, is a revision id (`r<n>`, a string; anything
   else is `bad_request`). The command thread compares it with the head revision
   before the method runs, for any method; when they differ the answer is
   `revision_mismatch` and nothing is executed. Like any executed answer it is
   cached under its `requestId`.
3. Stable codes so far: `unauthenticated`, `invalid_token`, `bad_request`,
   `session_mismatch`, `revision_mismatch`, `unknown_method`, `invalid_params`,
   `queue_full`, `internal_error`, plus the
   `CommandError` and `SessionError` codes passed through unchanged (with `step` for
   commands) and the `PluginError` codes of the plugin methods (`plugin_not_found`,
   `plugin_load_failed`, `bad_state`, and, new stable codes with m5-plugin-registry,
   `plugin_not_registered` and `plugin_not_approved`; item 21), and, new with
   m5-timeline, `peaks_pending` and `media_missing` on `GET /v0/peaks` (item 23),
   and `invalid_plan_metadata` (m5b-engine-plan-metadata, item 14). HTTP error bodies are `{ok: false, error: {code, message}}` with
   `unauthenticated` (401), `origin_not_allowed` (403) and `not_found` (404).
   `message` is for people and not stable. It is always valid UTF-8: the server never
   echoes request bytes it has not parsed as JSON (Origin, HTTP method and path), and
   replaces each byte of an exception message that is not UTF-8 (for example a
   Windows path in the ANSI code page inside an `IoError`) with U+FFFD. Every
   executed request gets exactly one response, also when the method throws
   something that is not a `std::exception` (`internal_error`).
4. Origin is checked at the HTTP upgrade. No Origin header (non-browser clients) is
   accepted; the token is still required. An Origin in the allow list is accepted.
   Anything else, including the literal `null` unless it is listed, gets 403 and no
   socket. The app scheme is the constant `siann://app` in `siann-protocol` (the
   Electron shell reuses it); the default allow list is that constant alone and the
   server options can replace it.
5. Idempotency: the server keeps, per `sessionId`, the exact response text of the
   last 1024 executed requests keyed by `requestId` (oldest evicted). The cache
   lives in the server, not the connection, so a duplicate after a reconnect still
   returns the original response. Envelope errors answered before execution
   (`bad_request`, `session_mismatch`, `queue_full`) are not cached: the request was
   never executed and may be retried with the same `requestId`. (m3-mcp) The
   command thread checks `sessionId` again before the cache, for a request queued
   before a `session.open` in the same pump: it is `session_mismatch`, not cached,
   and never answered from the cache. The MCP `scope_denied` is checked there too
   and is not cached either. (m7-lan-mode) The cache is keyed by the pair
   (credential, `requestId`), where the credential is the UI token, the MCP token
   or one LAN `clientId`: a request with the same `requestId` from another
   credential is a new request and is never answered from another credential's
   entry, so a cached result meant for its caller only (`lan.pairing_start`'s code)
   reaches no one else.
6. Plain HTTP requests need `Authorization: Bearer <token>` (401 otherwise). The
   routes so far are `GET /v0/health` returning `200 {"ok":true}` and, with
   m5-timeline, `GET /v0/peaks/<sha256 hex>` (item 23); everything else is 404.
   Further routes come with later features.
7. The token is 32 random bytes from `std::random_device` as lowercase hex,
   generated when the server is constructed, and handed to the launcher (Electron
   or the CLI) through the ready line of item 17. The protocol thread hands validated requests to the command thread
   through a bounded inbox; a full inbox answers `queue_full` at once and is never
   waited on. Protocol JSON uses the in-house strict parser and JCS serializer;
   nlohmann/json is not adopted while those suffice.
8. Methods so far (the surface m3-events-sync, m3-plans and m3-mcp build on; later
   features add methods, and an unknown name is `unknown_method`):
   - `session.inspect`, params `{}` (ignored). Result
     `{revision, documentHash, revisions}`: the head revision id, its
     `sha256:<hex>` document hash, and the number of revisions in the history.
   - `command.execute`, params `{commands: [command, ...]}` with the commands in
     their journal JSON form (`op` plus fields). A missing, non-array or empty
     `commands` is `invalid_params` without `step` (the `CommandError` code of the
     same name, for a bad field in one command, carries `step`). The list commits as one revision
     (all or nothing) with the server's `actor` and clock. Result
     `{revision: {...envelope, diff, target?}}`: the revision envelope as journaled
     (`id`, `parents`, `documentHash`, `cause`, `actor`, `time`), `diff` as
     `"<entityType>:<id>"` strings, and `target` when the cause has one. A command
     that does not parse or fails validation answers its `CommandError` code with
     `step`, the index in `commands`, and nothing is committed.

Protocol events v1 (decided 2026-11-04 with m3-events-sync; the wire details are in
`docs/schemas/protocol-events-v1.md`):

9. Events are opt-in per connection (`events: true` in the auth frame), so v0
   clients are unchanged. Envelope `{schema: "siann.event.v1", seq, sessionId,
   revision, type, ...payload}`. `seq` is one counter per session and server
   process for every event type, starting at 1, independent of the journal `seq`;
   `revision` is the head revision id. 64-bit values (`seq`, epochs, sample
   positions) are decimal strings. The auth reply carries the current `seq`, so a
   reconnecting client knows whether it missed events.
10. Each subscribed connection has a bounded outbox, flushed while the socket's
    buffered amount is below a high-water mark. A full outbox drops the event for
    that connection and counts it; nothing blocks and there is no replay buffer in
    v1, so the client sees a `seq` gap and calls `session.sync`.
11. `session.changed {revision, parents, cause, actor, time, documentHash,
    changedIds: [{ref: "<type>:<id>", change}]}` follows every commit, undo and
    redo after it is durable and published. `session.fetch {refs, revision?}` returns
    entities at that revision or the head (`missing: true` for absent ones;
    `revision_unavailable` for a revision no longer kept). `session.sync {cursor?}` pins the
    head document for the connection and returns it in chunks of at most
    `syncChunkEntities` entities (default 500), all at the pinned revision, chained
    by `next` cursors; a cursor that does not match the connection's pinned sync is
    `sync_cursor_invalid`. Entity JSON is the hashed form, so clients recompute
    hashes. `session.undo` and `session.redo` complete the command methods.
    Sync chunks carry `locators` as a single object (not an array) after
    `pluginSlots`, present only in the chunk that holds it; its ref is
    `locators:locators` (m5-ui-engine-loop-click, item 26).
12. Meters and playhead go on a separate WebSocket (`/v1/realtime`), authenticated
    by the same first frame, carrying only binary frames (`"SMTR"`, version 1,
    epoch, engine timestamp, playhead, playing flag, per-entity peak and RMS). The
    entity indexes refer to a `meters.legend {epoch, entities}` event sent after each
    graph publication. The newest legend is also part of the stream position: the
    auth reply and every `session.sync` chunk carry it as `meters` (null before the
    first graph), taken at the same `seq`, so a client that connects after the
    graph was published (the normal case: the engine publishes at open, the UI
    connects later) or lost the event in a gap can decode frames without waiting
    for the next structural edit. The publisher sends the newest values once per tick and drops
    the frame for a connection whose socket is congested; the audio thread still
    only writes the meterOutbox. In `siann-engine` the playing flag and the playhead
    come from the transport (`Transport::playing` and `position`), so a client sees
    a locate at once, also while stopped: a frame then goes out even with no meter
    reading yet (entry count 0). Without a transport the playhead is the newest
    meter block's position.
13. The auth reply and `engine.about` carry `{name, version, source: {url, commit,
    dirty}, license}` (ADR-0017, point 4), captured from git at build time with cache
    overrides `SIANN_SOURCE_URL` and `SIANN_SOURCE_COMMIT` for tarball builds.

Protocol v0, agent methods (decided with m3-mcp; the MCP mapping is in
`docs/schemas/protocol-mcp-v0.md`):

14. Every MCP tool is a one-to-one wrapper of a protocol method with the same
    params, result and error codes, so the UI and agents share one surface. New
    methods (all go through the command thread, honour `expectedRevision` and the
    idempotency cache like every method):
    - `command.list {}` -> `{commands}` (`command::commandNames()`; per-command
      parameter schemas are a follow-up, the registry has none yet).
      m5b-engine-buses-sends makes it `{commands, cascades}`, additively, so
      `commands` stays a string array for the app, MCP `list_commands` and
      `capabilities-full.json`: `cascades` maps a command name to the sorted
      entity types it may remove or change besides its target, for example
      `{"bus.remove": ["bus", "plugin_slot", "root", "send", "track"],
      "track.remove": ["clip", "plugin_slot", "root", "send"]}` (a bus that output
      to the removed bus is changed); a command without cascades is
      absent. The same feature adds `features.buses` and `features.sends` (both
      true) to `engine.capabilities`; m5b-engine-markers adds `features.markers:
      true` and the commands `marker.add`, `marker.move`, `marker.rename` and
      `marker.remove` to `commands` (no new method or MCP tool).
      m6c-engine-master-channel adds `features.masterMute` and
      `features.masterInserts` (both true) and the command `master.set_mute` to
      `commands`; MCP reaches it and `plugin.insert {master: true}` through
      `execute` (no new method or MCP tool), and an `engine.status` `plugins[]`
      row of a master slot carries `master: true` in place of `trackId`.
      m6c-sidechain adds `features.sidechain` (true) and the command
      `plugin.set_sidechain` to `commands`; MCP reaches it through `execute` (no
      new method or MCP tool), and an `engine.status` `plugins[]` row carries the
      slot's `sidechain` (`{trackId}` or `{busId}`) when it has one.
    - `engine.capabilities {}` -> `{about, scope, scopes: ["propose", "trusted"],
      commands, methods, features: {plans: true, proposals: true, audition: <a port
      is present>, transport: <a port is present>, render: true, plugins,
      peaks: true (item 23), gestures: <a port is present> (item 24),
      locators: true, cycle: <a transport port is present>, click: <a transport
      port is present> (item 26), planMetadata: true, agents: <a transport port is
      present> (item 29), agentRequests: <as agents> (item 32)},
      limits: {syncChunkEntities,
      inboxCapacity, idempotencyCapacity, agentIdleMs, agentsRetained,
      agentRequestsPerAgent: 16, agentRequestTextChars: 4000, agentRequestWaitMs
      (default 25000, item 32), agentRequestsClosedRetained: 16}}`.
      `scope` is the MCP scope the launcher
      set. `plugins` is `false` until a plugin port is present (item 19), then
      `{formats: ["clap", "vst3", "au"] as this build hosts them, flags:
      ["sampleAccurateParameters", "midiInput", "midiOutput", "sidechain",
      "variableLatency", "editor"]}`, host-level and from `ServerOptions`
      (siann-protocol links no JUCE); the per-instance values are in items 18 and
      19 (m4-juce-formats, decided 2026-11-08).
    - `plan.submit {steps, readSet?: ["<type>:<id>"], baseRevision?, title?,
      intent?, request?}` (default base: the head) -> the `siann.plan.v1` object with its
      lifecycle fields and the `actor` the server set. A title or intent outside
      the limits is `invalid_plan_metadata`; any other param is `invalid_params`
      ("Plans", decisions of 2026-11-15). `request` (`arq_<hex>`, item 32) links
      the plan to an open agent request, unhashed ("Plans").
    - `plan.status {plan}` -> the plan object plus `stale: [{ref, change}]`
      (`PlanStore::validate`) and `proposalBranch` when it is proposed.
    - `plan.approve {plan, steps?}` -> the approved plan, or with `steps` (step
      indexes) the approved sub-plan (partial approval).
    - `plan.reject {plan, note?}` -> the rejected plan.
    - `plan.apply {plan}` -> `{revision}`, published like `command.execute`.
    - `plan.rollback {plan}` or `{revision}` (exactly one, otherwise
      `invalid_params`) -> `{revision}` (the inverse revision). `revision`
      (m5b-bridge-native-client) names a `plan` or `branch-merge` revision on
      main (main's first-parent chain; `not_found` otherwise) and is rolled back
      through the history without the plan store (`not_found`, `not_a_plan`,
      `rollback_conflict` unchanged), for a plan applied by an earlier engine
      process; when the store holds a plan with that `appliedRevision` its state
      becomes `rolled_back` and `plan.changed` is published.
    - `plan.propose {plan}` -> `{branch, revision}` (the branch's plan revision).
    - `proposal.merge {branch}` -> `{revision}` (the branch-merge revision).
    - `proposal.discard {branch}` -> `{}`.
    - `audition.hear {side: "main" | "<branch>"}` -> `{heard}` (`"main"` or the
      branch).
    - `render.start` and `job.status` (Jobs v0), `session.save` and
      `session.open` (item 16).
    - `session.inspect` adds `branches` (the open proposal branches) and, when an
      audition port is present, `heard`.
    Errors pass the `CommandError`, `SessionError`, `EngineError` and audition codes
    through unchanged, with `data` as in item 2. New stable codes: `scope_denied`,
    `audition_unavailable`, `not_supported`, `request_timeout`.
15. MCP transport: Streamable HTTP on the protocol server. `POST /v0/mcp` with
    `Authorization: Bearer <mcp token>` (the MCP credential, not the UI token; see
    Scopes v0; 401 otherwise; a request with an Origin header
    not in the allow list is 403, as at upgrades); the body is one JSON-RPC 2.0
    request or notification. The reply is `application/json` with exactly one
    JSON-RPC response (no SSE in v0); a notification gets 202 with an empty body.
    `initialize` (protocolVersion `2025-06-18`, capabilities `{tools: {}}`,
    serverInfo `{name, version}` from BuildInfo) assigns `Mcp-Session-Id` (a
    response header, `mcp_<random hex>`), required on every later request: 400
    when missing, 404 when unknown, so the client initializes again.
    m5b-engine-plan-metadata: `initialize` reads `params.clientInfo.name` (the
    agent's name, sanitised as "Plans" says), and each MCP session is an agent
    (item 29). `DELETE /v0/mcp` with the session header ends the session: 204 with
    an empty body, after which the header is unknown (404); without the header it
    is 400, with an unknown one 404. Any other HTTP method is 405 as before. A
    session that sends no request for `ServerOptions::agentIdleMs` (default 300 s)
    is shown disconnected but not ended: its next request reconnects it. At most
    `agentsRetained` (32) agents are kept; a new one past that forgets the oldest
    disconnected agent, or, when all are connected, ends the oldest session.
    `notifications/initialized`, `ping`, `tools/list` and `tools/call` are served;
    an unknown method is JSON-RPC `-32601`, malformed JSON `-32700`, a bad envelope
    `-32600`, bad tool arguments `-32602`. A tool call maps to the protocol request
    with `requestId = "<Mcp-Session-Id>/<jsonrpc id as canonical JSON>"` and the
    server's current `sessionId`, so a client's retry of the same id returns the
    original answer (item 5) and ids of different clients never collide. Success:
    `result.content[0].text` is the method result as canonical JSON and
    `result.structuredContent` the same object. A protocol error: `result.isError:
    true` with the error object `{code, message, step?, data?}` as the text and as
    `structuredContent.error`. The protocol thread waits for the command thread's
    answer at most `ServerOptions::mcpRequestTimeout` (default 30 s), then answers
    JSON-RPC `-32000` with `data.code: "request_timeout"`; a full inbox is
    `queue_full` at once. The command thread never waits on the protocol, so the
    wait graph stays acyclic ("Threads and waiting rules"). A stdio shim is a later
    item. m5b-engine-agent-requests: one tool, `next_request`, is not answered in
    the pump that runs it when nothing is queued: the command thread parks the
    call (it never blocks; the transport thread keeps waiting on its answer) and
    answers it in a later pump, when a request is queued for that agent or once
    the wait has passed on `ServerOptions::steadyClock` (the command loop wakes
    at least every 250 ms, which is the resolution). The wait is clamped below
    `mcpRequestTimeout` (at most `mcpRequestTimeout` minus 1 s, and never under
    0), so a parked call is answered before the transport gives up. An empty
    answer is not cached and is not an action (item 32).
16. Open and save. `session.save {}` writes the checkpoint (`Session::checkpoint`)
    and returns `{revision, path}` (the `session.json` path). `session.open {path}`
    goes through `ServerOptions::openSession`, a callback the launcher supplies (the
    engine host rebinds its playback engine and auditioner inside it). On success the
    server serves the new session: a new `sessionId` (item 1), the event stream's
    head moved to the new session's head (its `seq` keeps counting, so subscribers
    see no gap), sync pins forgotten, the idempotency cache dropped with the old
    session, and the old session's plans gone with it (render jobs already queued
    finish into the old bundle and stay queryable by id). The result is
    `{sessionId, revision, documentHash}`; requests still naming the old id get
    `session_mismatch`; subscribed connections receive `session.opened {sessionId,
    revision, documentHash}` (the event carries the new `sessionId`). A path that
    does not exist is `not_found`; without an `openSession` callback the method is
    `not_supported`. A bundle whose lock another live process holds ("Session
    bundle") answers `session_locked`, and the old session stays served; so does any
    other `SessionError` the open throws, with its code (`siann-engine` since
    m5-engine-sessions-devices, item 22).

Protocol v0, launcher (decided with m0-electron-shell):

17. Launcher handshake. `siann-engine --session <bundle> [--host 127.0.0.1]
    [--port 0] [--mcp-trusted]
    [--lan --lan-state <dir> [--lan-host <addr>] [--lan-port 0] [--ui-dir <dir>] [--lan-forget-clients]]
    [--owner-window <handle>]
    [--device <id>] [--device-backoff <initialMs>:<maxMs>:<resetAfterMs>]
    [--midi-device <fake|system>] [--fake-callback-nanos N] [--fake-open-failures N]
    [--fake-outputs N]
    [--plugin-dir <dir>]... [--plugin-registry <file>] [--test-wedge]
    [--record-ring-frames N] [--test-writer-stall-millis M] [--test-hold-commit <file>]
    [--test-midi-script <file>]`
    (`--test-wedge`: test-only, serves with no stop flag so stdin EOF and SIGTERM
    are ignored; the last four: test-only, the first two force a recording overflow,
    the third holds a recording's commit until the file exists and the fourth scripts
    the fake MIDI input; each is a usage error unless the environment has
    `SIANN_SHELL_TEST=1`)
    writes exactly one line to stdout once it is
    listening,
    `{"schema":"siann.engine.ready.v0","port":<n>,"token":"<64 hex>","mcpToken":"<64 hex>","sessionId":"ses_<hex>","pid":<n>,"about":{...aboutJson()}}`,
    and nothing else on stdout for the life of the process (diagnostics go to
    stderr). Hosted plugins and JUCE print to the process's stdout, so before
    any plugin can load `main()` duplicates the launcher's stdout for the ready
    line and points fd 1 (and, on Windows, the standard output handle) at
    stderr, so nothing of theirs reaches the handshake (`siann_test_plugin`
    prints a line when it loads, and the launch tests check the ready line is
    still the first and only stdout line). Where that output goes: on POSIX fd 1
    is the kernel's, so any plugin's stdout output lands in the shell's stderr
    log; on Windows it does for code sharing the engine's CRT, while a plugin
    with its own CRT holds the handle value the launcher passed in
    `lpReserved2`, which the redirect closes. `main()` re-occupies the freed value
    with `NUL`, so that plugin's writes normally succeed into `NUL`, or fail if
    re-occupying did not land on the value; either way the output is dropped and
    a handle the engine opens later cannot receive it. A dedicated handshake pipe from the
    launcher would carry the plugins' stdout to the log on Windows too; it
    needs the shell to spawn a fourth stdio pipe and the launch tests to hand an
    `lpReserved2` block to the child, and is deferred. Tokens never appear on the command line or in the environment. The
    engine exits with code 0 when its stdin reaches EOF (the launcher holds the
    pipe, so a dead launcher never leaves an orphan) and on SIGTERM / CTRL_BREAK.
    A bad launch (a `--session` that is an existing file, a bad option) exits 1
    with one JSON error `{ok: false, error: {code, message}}` as the last line of
    stderr (JUCE and plugins may print before it) and nothing on stdout. A bundle
    another live engine (or any process holding a `Session` on it) serves is such a
    launch: exit 1 with `session_locked` (m5-engine-sessions-devices; "Session
    bundle", `lock`). Electron reads the ready line and exposes only
    `{port, token}` to the renderer through the preload bridge; `mcpToken` stays
    in the main process. The Plans tab's Copy connection settings asks the main
    process to write the MCP address and `mcpToken` to the system clipboard; the
    key is never sent to the renderer or drawn (decided by the maintainer,
    2026-12-25, m5c-ui-plans).

Protocol v0, transport and engine status (decided with m4-engine-device):

18. `transport.play {}`, `transport.stop {}` and `transport.locate {frames}`
    (`frames` a non-negative decimal string, item 9; anything else `invalid_params`)
    return `{playing, position, cycle, click: {enabled, gainMilliDb}}` (item 26
    adds `cycle` and `click`; item 28 `recording` and `armed`; item 34 `punch`,
    `preroll` and `countIn`), `position` a decimal string, from
    `Transport::playing` and `position`: a locate reports its target at once, and the playhead
    reaches it when the butler is ready ("Locate"). `engine.status {}` returns
    `{device, deviceError?, playing, cycle, click, xruns, maxCallbackMicros,
    unmeasuredCallbacks, underruns, srcUnderruns}` (`cycle` and `click` as in item 26;
    item 41 adds `midiEventsDropped`). `device` is null or `{id, sampleRate, bufferFrames,
    inputLatencyFrames, outputLatencyFrames}` as the device reported them, `id` being
    `fake`, `<type>/<name>`, or `default` for the default device. `deviceError
    {code, message}` is there when `device` is null and says why ("Process model").
    `xruns`, `unmeasuredCallbacks`, `underruns` and `srcUnderruns` are decimal strings
    and `maxCallbackMicros` is a number, as in `siann-cli play`, all since the device
    started: the driver's `CallbackTimer` for the first three fields (a known miss
    can be driven with `--fake-callback-nanos`). With a plugin port (item 19)
    `engine.status` also returns `plugins: [{slotId, trackId, format, uid, state:
    "running" | "missing", error?: {code, message}, capabilities, latencyFrames,
    tailFrames, callbacks, xruns, maxCallbackMicros, unmeasuredCallbacks,
    midiOutputOverflows, midiOutputSysex}]`, one per plugin slot of the heard document: the
    counters since the instance was created, from the `PluginNode`'s per-instance
    `rt::CallbackTimer`, decimal strings and a number as the driver's fields are;
    `capabilities` the six booleans of the loaded instance. A missing plugin has
    no instance: its `capabilities`, `latencyFrames`, `tailFrames` and counters
    are null, its slot keeps its `stateBlob` in the document and passes audio
    through (m4-plugin-node and m4-juce-formats, decided 2026-11-08). All four
    methods go through the
    command thread, honour `expectedRevision` and the idempotency cache, and are in
    `engine.capabilities`' `methods`. They reach the engine through
    `ServerOptions::transportPort` (`protocol::TransportPort`; siann-protocol does not
    link the playback engine); without one they are `not_supported`, and without a
    running device `no_device` is the transport methods' answer, a new stable code.
    MCP tools wrap them one to one (item 14, m5-engine-sessions-devices): `play`,
    `stop`, `locate {frames}`, `engine_status` and `list_devices` (item 22) in the
    propose scope, and `select_device {id}` in the trusted scope, because it changes
    the device the served session plays on for every client (an agent may listen and
    move the playhead, not take the user's output away). `set_cycle` and
    `set_click` (item 26) are in the propose scope too.

Protocol v0, plugins (decided 2026-11-08 by Fable, delegated by the maintainer,
with the M4 wave 2 and 3 plans):

19. Plugin methods, through `ServerOptions::pluginPort` (`protocol::PluginPort`,
    implemented by the engine host as `TransportPort` is; siann-protocol links no
    plugin host). Without a port they are `not_supported`; a core-only build
    answers `no_plugin_host` for `vst3` and `au`. `plugin.instantiate` and its
    `job.status` are in "Commands and jobs", Jobs v0, plugins.
    `plugin.open_editor {slotId}` and `plugin.close_editor {slotId}` run on the
    command thread; the engine's main thread opens the window, owned by
    `--owner-window` on Windows; both return `{slotId, editorOpen, nativeHandle}`.
    Errors: `not_found` (no such slot), `plugin_missing` (the slot's plugin did
    not load), `editor_failed` (the plugin has no editor, or a CLAP plugin in the
    headless target, which has no window to embed into), `no_plugin_host`. A
    window closed from its title bar leaves `editorOpen` false in the next result
    (m5-clap-editor-window). `--open-editor` and
    `SIANN_OPEN_EDITOR` are removed ("Process model"). All of them go through the
    command thread, honour `expectedRevision` and the idempotency cache, and are
    in `engine.capabilities`' `methods`; none is an MCP tool (`kNotMcp` gives
    the reasons: an editor needs a desktop window, agents reach plugin slots
    through plan steps, and no command sets a plugin parameter, so in v0 agents
    have no path to `plugin.set_parameter`'s live parameters).
20. `plugin.set_parameter {slotId, paramId, value}` (m4-crash-recovery): the live
    parameter path for a hosted plugin. `paramId` is a string, the id the
    instance's parameter list reports (`PluginParameterInfo::id`; a CLAP plugin's
    decimal `clap_id`), and `value` a normalized number from 0 to 1 as
    `setParameter` takes. The method runs through the command thread like every
    method but mutates no document and is not journaled. For a CLAP slot it hands
    one `ParamChange` (the parameter's index) to the control dispatcher through
    `controlInbox` ("Two channels into the audio thread"), which sends it on
    `paramInbox` to the slot's `PluginNode` (the dispatcher's key
    `plugin:<slotId>`); the instance gets it as a parameter event at the start of
    the node's next processed block: a live value has no timeline position, so
    it lands at offset 0 of that block (the "Precision contract"'s sample
    accuracy is about lane points).
    Between the driver and that block the node keeps the latest value per
    parameter in a set with room for every parameter the instance listed when the
    plugin table installed it (allocated then, on the control thread), so however
    many are set while the transport is stopped, each lands at the first block
    played and none is dropped; a parameter the plugin added after install goes
    through `PluginControl::setParameter`, which a CLAP instance also delivers by
    its next block. The waiting rules' full-queue rule stays the only bound: the
    dispatcher coalesces a full `paramInbox`. A VST3 or AU slot never goes
    through `paramInbox`, by choice: the engine host calls
    `PluginControl::setParameter` on the main thread. (Since m6a-precision a
    JUCE instance does apply the block's `parameterValue` events, a lane's,
    before `processBlock`: "Precision contract", M6a amendments 3; a live value
    for a VST3 or AU slot still takes the main-thread path.) Neither path calls the plugin from the audio thread outside its
    block. The value
    lives in the instance until its state is next captured, so a crash before
    that leaves the last durable revision and the relaunched engine never re-runs
    the change ("Gestures"). Errors: `not_found` (slot or parameter),
    `plugin_missing`, `queue_full`, `not_supported` without a port. It stands in
    for `gesture.begin` / `param.set` / `gesture.end` on plugin parameters, which
    arrive when a gesture's end has a command to commit for one (plugin state
    capture, automation: M6a); the method stays as the one-shot form. Rejected:
    carrying a test plugin's crash trigger in its state blob, because a durable
    trigger re-crashes the relaunched engine at its first block (the fake device
    runs callbacks while stopped) and the shell gives up after five restarts.

Protocol v0, plugin registry (m5-plugin-registry, decided 2026-11-09 with the M5
spec check):

21. A session never chooses what code loads. The engine host keeps a
    `host::PluginRegistry` of installs keyed by `{format, path}`, each `{uid: string
    | null, name, approved}`; `uid` is known once the install has been probed. At
    launch it holds `PluginHost::scan`'s paths over the platform's standard
    directories and every `--plugin-dir` (item 17), each carrying the uid, name and
    approval the `--plugin-registry` file holds for that path; nothing is probed at
    launch (`scan` runs no plugin code, "siann-host"). Methods, both through the
    command thread, honouring `expectedRevision` and the idempotency cache, in
    `engine.capabilities`' `methods`, `not_supported` without a port:
    `plugin.registry {}` returns `{plugins: [{format, path, uid, name, approved}]}`,
    leaving out an install the bound session refuses (inside its bundle, after
    `session.open`, or on a share);
    `plugin.approve {format, path, approved, uid?}` (`format` one of clap, vst3, au, lv2,
    `path` a string, `approved` a boolean, `uid` a non-empty string; otherwise
    `invalid_params`) returns the entry. Approving an unprobed install probes it with `scanPath` (running its code
    is the user's choice at that moment), records uid and name, and persists; a probe
    that fails answers its `PluginError` code (`plugin_not_found`,
    `plugin_load_failed`) and leaves it unapproved. `approved: false` needs no probe.
    A path the registry does not hold is `plugin_not_registered`. The flag takes effect at the
    next instantiate or relaunch. Neither method is an MCP tool: an agent must not
    choose what code loads.
    Every load goes through the registry (`PluginInstanceTable::sync`,
    `RenderInstanceSet`, `EngineHost::instantiate`). A slot resolves by `{format,
    uid}` to the approved installs with that uid: one is it; several, and the slot's
    path chooses, otherwise `plugin_not_registered` naming the ambiguity; none is
    `plugin_not_approved` when an unapproved install of it is registered and
    `plugin_not_registered` otherwise. The slot's `path` is only a hint: a refused
    hint (`unc_path`: a share or device path, `\\server\share`, `//server/share`,
    `\\?\...`, `\\.\...` or `\??\...` with either separator, and on Windows any root that is
    not a drive letter and one leading separator then a segment of dots or question
    marks, `\.\...` or `\?\...` (`model::pluginPathRefusal`), `inside_bundle`:
    a path inside the session bundle) or an unknown one (`unregistered_path`) is
    ignored and never opened, and the `plugin_not_registered` message names its
    reason. The same refusal applies to the installs themselves (fix round 1 of
    m5-plugin-registry): a path `scan` lists inside the session bundle or on a share
    is not registered, wherever it was found (a `--plugin-dir` that holds the bundle,
    a `CLAP_PATH` entry), and is one diagnostic; and `plugin.approve`,
    `EngineHost::instantiate` and every slot load check the resolved install's own
    path before any library opens (`plugin_not_registered`, the message naming
    `unc_path` or `inside_bundle`). `plugin.instantiate` answers `invalid_params` for a UNC path or a path
    inside the bundle before any plugin host is reached; with a `path` it needs a
    registered install there (job failed, `plugin_not_registered`, message
    `unregistered_path`) that is approved (`plugin_not_approved`), with a `uid` and no
    path exactly one approved install. `plugin.insert`, a pure command with no
    bundle in reach, rejects a UNC path with `invalid_params`. A missing slot keeps its
    `stateBlob` and passes audio through. A state blob names a file only as
    `sha256:` and 64 lowercase hex digits (`model::isStateBlobHash`): `blobPath`
    throws `bad_state` otherwise, so a blob never reads outside `<bundle>/blobs`.
    Files: `{"schema": "siann.plugin_registry.v0", "plugins": [...]}` as the method
    lists them, written atomically on every approval; a file that does not parse
    is one diagnostic and an empty registry. A library holding several plugins is
    one install, approved as the plugin `uid` names: without one it is
    `invalid_params` naming the uids it holds, a uid it does not hold is
    `plugin_not_found`, and another uid than the recorded one probes again and moves
    the install to it (one plugin of such a library is approved at a time;
    follow-ups). LV2 is the exception (m7-headless-host, "siann-host", M7 amendment
    6): its installs are keyed by `{path, plugin URI}`, one for each plugin of a
    bundle, each approved on its own.
Protocol v0, devices and sessions (decided with m5-engine-sessions-devices; item 21
is m5-plugin-registry's):

22. `engine.devices {}` returns `{devices: [{id, type, name, isDefault, current}]}`.
    `id` is what `--device` takes: `fake` on every build (`type` `"fake"`, `name`
    `"fake"`, `isDefault` false), and on a `SIANN_WITH_JUCE` build `<type>/<name>`
    for every output device `JuceAudioDevice::listOutputDevices()` reports, the same
    enumeration `siann-cli devices` prints, `isDefault` as JUCE reports it for each
    device type. `current` marks the device the engine runs or is trying to open:
    the entry whose `id` is the selected one, or the first `isDefault` entry (the
    default output device of the first type, which the engine opens) when it was
    launched without `--device` and nothing was selected since.
    `engine.select_device {id}` returns `engine.status`'s `device` object. An `id`
    not in the list is `not_found` and leaves the current
    device running. Otherwise the host stops the transport and the driver, closes the
    running device and opens the named one on the main thread exactly as a reopen
    does ("Process model": stopped at the playhead, counters from zero), its backoff
    count from zero. When that open fails the method answers `device_open_failed`
    (or the device's own code), the old device stays closed, `engine.status` shows
    `deviceError`, and the main thread's tick keeps retrying the named device under
    the backoff. While the session's first graph could not be built, the host
    remembers the choice for when it can and answers the current `deviceError`'s
    code (a choice with a rate or a buffer size is not remembered, item 44). A missing or non-string `id` is `invalid_params`. Both go through the
    command thread, honour `expectedRevision` and the idempotency cache, are in
    `engine.capabilities`' `methods`, and reach the engine through `TransportPort`
    (`devices`, `selectDevice`); without a port both are `not_supported`.
    The device's own rate and buffer size, `separateInputOutput` and
    `engine.open_control_panel` are item 44 (m5c-engine-device-config).
    M5b (m5b-engine-record) adds inputs. Every `engine.devices` entry carries
    `inputChannels` and `outputChannels`: integers where known (`fake` 2 and 2, the
    running device's counts as it opened), null otherwise. A `SIANN_WITH_JUCE`
    build lists its output devices and, after them, the input devices that are
    not also output devices (`outputChannels` 0), and counts channels only on the
    device it has open: it never creates a second driver instance to count them
    (ASIO allows one). `engine.select_device {id, inputId?}` opens an input with the
    output: `inputId` names a listed entry with inputs, the same device or, where
    the backend allows it, another one (a JUCE type pairs an output device and an
    input device of that type; another type is `invalid_params`). Omitted, no
    input is opened. A non-string `inputId` is `invalid_params`, an unlisted one
    `not_found`; `id` must have outputs. The host remembers the input across
    reopens, the backoff and `session.open`. The result and `engine.status`'s
    `device` gain `input`: null, or `{id, channels, latencyFrames}`, the channels
    the device opened and its input latency. Every device reports the channels
    it opened: an input that opened none (an output-only device named as its own
    input) is no input, `input` null, and the listing's entry then says 0. A
    listing that does not count an input's channels has up to 32 asked of it.
    Capture, metering and device-side SRC's input resampler use the channels
    the device opened, never the count asked for.
    Without an input the record methods
    (item 28) answer `no_input` and playback is unaffected.
    `session.open {path}` (item 16) works in `siann-engine`: `ServerOptions::
    openSession` opens the new `Session` (taking its lock, so a locked bundle is
    `session_locked` and nothing changes) and rebinds the `EngineHost` to it, a new
    `PlaybackEngine`, `Auditioner` and meter publisher (a new `meters.legend`),
    pending `plugin.instantiate` instances dropped. The device object is kept, never
    recreated (only closed so it can open again): the new engine's driver opens it at the new session's
    rate exactly as at launch, so a rate change renegotiates and no `deviceError` or
    backoff cycle results. The old session is destroyed after the rebind, which
    releases its bundle's lock; render jobs already queued keep their own snapshot
    and bundle path. `AuditionPort` is one object for the host's life, so an engine
    whose session recovers or is replaced keeps `audition.hear`. Documented in
    docs/schemas/protocol-engine-v0.md.

Protocol v0, peak pyramids (decided with m5-timeline; docs/schemas/protocol-peaks-v0.md):

23. Peak pyramids (m5-timeline). The engine computes one pyramid per media file
    from `<bundle>/media/<hash>.<ext>` and caches it at
    `<bundle>/peaks/<sha256 hex>.peaks`, written atomically through siann-io
    (regenerable: a missing or unparseable file is rebuilt, never an error). File:
    little-endian; header magic `"SPKS"`, version u8 = 1, channels u8, levels u8,
    reserved u8 (0), frames u64, sampleRate u32; then per level: binFrames u32
    (256 * 4^k for k = 0.., the last level the first whose bin count is at most 1),
    binCount u32 = ceil(frames / binFrames), then binCount * channels pairs of int16
    `{min, max}` of the samples in the bin, channel-interleaved, saturating. A sample
    `x` becomes `floor(x * 32767 + 0.5)` clamped to [-32768, 32767] (NaN is 0), so
    full scale is +-32767 and anything beyond saturates; a partial last bin holds
    only the frames the media has. Media longer than 256 * 4^11 frames (about 6 h at
    48 kHz) or with more than 255 channels is `too_large`. The renderer fetches it
    with `GET /v0/peaks/<sha256 hex>` and `Authorization: Bearer <UI token>` (item
    6): 200 `application/octet-stream` with the whole file; 202 `{ok: false, error:
    {code: "peaks_pending"}}` when the pyramid is not cached yet, which queues its
    computation on the jobs worker (Jobs v0: one at a time, off the command and
    audio threads; one job per hash while it is queued or running) and is retried by
    the client under the sync retry backoff; 404 `not_found` when the hash is not
    the `contentHash` of a media entity in the served head document (the hash is
    checked for form, 64 lowercase hex, and against the document before any file is
    named, so no other bundle file is readable); 404 `media_missing` when the media
    file is absent; 500 with the job's code (`decode_failed`, `too_large`, ...)
    once when the computation failed, the next request queueing it again; 401 and
    403 as every route (the Origin, when sent, must be in the allow list of item 4).
    A pyramid is served from the cache file without the command thread: the
    protocol thread reads a copy of the head's media table, which the command
    thread refreshes after every request it handles and every revision it
    publishes. The renderer's origin is not the engine's, so the route answers the
    CORS preflight (`OPTIONS` with an allowed Origin, no token: 204 with
    `Access-Control-Allow-Origin` echoing it, `-Methods: GET`, `-Headers:
    authorization`) and every answer to an allowed Origin carries
    `Access-Control-Allow-Origin`. `peaks_pending` is a new stable code;
    `engine.capabilities.features.peaks` is true.

Protocol v0, fader gestures (decided with m5-mixer; the wire details are in
`docs/schemas/protocol-gestures-v0.md`):

24. Five methods hold a continuous gesture on a track fader ("Gestures"):
    `gesture.begin {target}` returns `{target, startValue, leaseMs}`;
    `gesture.update {target, value}` and `gesture.hold {target}` return `{}`;
    `gesture.end {target, value?}` returns `{target, startValue, value, revision}`,
    `revision` being the envelope `command.execute` returns, or null when the gesture
    never moved; from m6a-write-passes it adds `writing: true`, with `revision`
    null, when a write pass is open on the target (item 37); `gesture.cancel {target}` returns `{}` and the sound returns to the
    document's value. `target` is `{ref: "track:<id>", param: "gain" | "pan" |
    "mute"}` and `value` a number in the entity's units (milli-dB, pan units, 0 or 1);
    `gesture.end`'s `value`, when given, is one last update before the end. All five
    run on the command thread through `ServerOptions::gesturePort`
    (`protocol::GesturePort`, implemented by the engine host over `PlaybackEngine`
    as `TransportPort` is); without a port they are `not_supported`. They honour
    `expectedRevision`. `gesture.begin`, `gesture.end` and `gesture.cancel` are in
    the idempotency cache; `gesture.update` and `gesture.hold` are not (latest wins,
    and running one twice changes nothing). Lease: a gesture belongs to the
    connection that began it; `leaseMs` is `ServerOptions::gestureLeaseMs` (default
    5000, measured on `ServerOptions::steadyClock`, injected by tests); every
    `gesture.*` request of the owner on the target renews it. `pump()` ends a lease
    not renewed for `leaseMs`, and a connection's close ends its gestures at once
    (the close reaches the command thread through the inbox, after the connection's
    queued requests), both committing the last accepted value with the server's
    actor. Every gesture that closes publishes `gesture.ended {target, reason:
    "ended" | "cancelled" | "lease_expired" | "disconnected", startValue, value,
    committed}` (`committed` the revision id or null) after the commit's
    `session.changed`. New stable codes: `gesture_held` (another connection holds
    the target), `no_gesture` (`update`, `hold`, `end` or `cancel` with no open
    gesture), `gesture_open` (`begin` while this connection already holds the
    target). `not_found` (no such track), `invalid_params` (a bad target or value)
    and the commit's `CommandError` codes (`invalid_gain`, `invalid_pan`, ...) and
    `audition_not_found` pass through; a commit that fails closes the gesture as
    cancelled. A gesture commits on the side heard (main, or the auditioned
    proposal, `PlaybackEngine::setGestureBranch`). `engine.capabilities` lists the
    five methods and `features.gestures` (whether a port is present). They are not
    MCP tools: an agent changes a fader through commands and plans. Mute and solo
    buttons commit through `command.execute` (`track.set_mute`, `track.set_solo`):
    no gesture, and a solo change recompiles.

Protocol v0, plans in the UI (decided with m5-plan-review; the wire details are in
`docs/schemas/plan-v1.md`, "Protocol methods", and `protocol-events-v1.md`):

25. The renderer must find a plan an agent submitted and show its diff before
    anyone approves it. `plan.status` answers one plan by hash and `plan.propose`
    needs an approved plan, so neither serves a review-before-approve diff, and
    the renderer never computes command results itself.
    - `plan.list {}` returns `{plans: [...]}`, every plan of the session in
      submission order (`PlanStore` keeps the order its plans were first
      stored in; a sub-plan follows the plans before it), each entry the object
      `plan.status` returns for it (the lifecycle fields, `stale`, and
      `proposalBranch` while proposed).
    - `plan.preview {plan}` returns `{revision, documentHash, stale, entities}`:
      `prepareTransaction(plan.steps)` at main's head document without
      committing (what `plan.apply` would produce now). `revision` and
      `documentHash` are the head's, `stale` is as `plan.status` reports it, and
      `entities` is the union of the plan's writeSet refs and the refs of the
      diff between the head and the prepared document, sorted by `(type, id)` as
      byte strings like the entity sets, each `{ref, before, after}` with the
      entity JSON at the head and in the prepared document, `null` when absent.
      A step that fails at the head answers that step's `CommandError` with
      `step`, as `command.execute` does, and nothing changes. A plan in any state
      previews (a rejected or applied one too), always against the head: an
      applied plan that added an entity answers `already_exists`, so the UI
      does not preview applied and rolled-back plans and shows "applied at
      <revision>" from `appliedRevision` instead.
    - Event `plan.changed {plan, state, proposalBranch?, title?, intent?, actor?,
      rejectionNote?}` (the metadata and the note, m5b-engine-plan-metadata, from
      the stored plan, so every client and the agent see a rejection's note and
      the engine's "partially approved as ..." without another request) is
      published once per lifecycle transition, after the response and after any `session.changed`
      of the same request: `plan.submit` of a new plan (`validated`),
      `plan.approve` (`approved`; a partial approval publishes the original
      `rejected`, then the sub-plan `approved`, or `validated` when its approval
      was `plan_stale`), `plan.reject`, `plan.apply`, `plan.rollback`,
      `plan.propose` (`approved` with `proposalBranch`), `proposal.merge`
      (`applied`, no `proposalBranch`) and `proposal.discard` (`approved`, the
      link dropped). The server compares the plans' states and links before and
      after each request, so a request that leaves every plan as it was (a
      refusal, `plan_stale` on approval, a resubmitted identical plan) publishes
      nothing; the events follow submission order.
    - Event `audition.changed {heard}` (`"main"` or the branch id) is published
      whenever the side heard differs after a request on the command thread from
      what it was before it: `audition.hear`, `proposal.merge` and
      `proposal.discard` of the heard branch, an MCP `audition` call, and
      `session.open` (which hears main of the new session). Hearing the side
      already heard publishes nothing. Without an audition port it never fires.
      While a plan preview is heard (item 45) the payload is `{heard: "preview",
      plan, steps}`; a preview of other steps, or of another plan, is a change.
    - Both methods run on the command thread, honour `expectedRevision`, are
      listed in `engine.capabilities` `methods`, and are the MCP tools
      `list_plans` and `preview_plan` in the propose scope (m5b-protocol-parity:
      read only, and an agent previewing its own plan sees what the reviewer
      sees). Plans stay in engine memory, not in
      the bundle.

Protocol v0, locators, cycle and click (decided with m5-ui-engine-loop-click, UI
redesign E-1; the wire details are in `docs/schemas/protocol-engine-v0.md`):

26. `session.set_locators {left, right}` is a command (through `command.execute`,
    plans and MCP `execute`). `transport.set_cycle {enabled}` and
    `transport.set_click {enabled, gainMilliDb?}` (`gainMilliDb` an integer in
    [-60000, 0], default -12000, omitted keeps the current value; anything else
    `invalid_params`) change engine state, never a revision. `transport.play`,
    `stop`, `locate` and these two return `{playing, position, cycle, click:
    {enabled, gainMilliDb}}`; `engine.status` carries the same `cycle` and `click`.
    `transport.changed {cycle, click: {enabled, gainMilliDb}}` is published to every
    subscribed connection when either value actually changes, whoever asked (item 34
    adds `punch`, `preroll` and `countIn` to both). Both
    methods go through the command thread, honour `expectedRevision` and the
    idempotency cache, answer `not_supported` without a transport port and
    `no_device` without a running device, and are in `engine.capabilities`'
    `methods`; `features.locators` is true, `features.cycle` and `features.click`
    are true with a transport port. MCP tools `set_cycle` and `set_click` wrap them
    one to one in the propose scope. The engine host keeps both flags across
    `engine.select_device` and takes the cycle flag of the session `session.open`
    opens (from its checkpoint, "Session bundle"), and the punch flags with it (item
    34); the click, pre-roll and count-in states are engine state only.

Protocol v0, create and import (decided with m5b-engine-project-media, UI redesign
UR-2; the wire details are in `docs/schemas/protocol-engine-v0.md`):

27. `session.create {path, name?}` creates an empty bundle and serves it, through
    `ServerOptions::createSession(path, name, sampleRate)`, a callback the launcher
    supplies (`siann-engine` creates the `Session`, taking its lock, rebinds the
    engine host as `session.open` does, then destroys the old `Session`, which
    releases its lock). `path` must be absolute and not exist: a relative or UNC
    path (`\\server\share\...`, `\\?\UNC\...`) is `invalid_params`, any existing
    file, directory (empty or not) or bundle is `already_exists`, a missing parent
    directory is `not_found`; nothing is created then. `root.name` is `name` or
    the path's stem. The sample rate is the rate the output device runs at
    (`TransportPort::status().device->sampleRate`), 48000 with no device or no
    transport port ("Sample rate and media"). Everything after the callback is
    `session.open`'s (item 16): a new `sessionId`, `session.opened`, the result
    `{sessionId, revision, documentHash}`. Without a `createSession` callback the
    method is `not_supported`. `media.import {path, clientImportId}` is a job
    ("Commands and jobs", Jobs v0, import). Both read or write paths on the user's
    disk: the MCP tools `create_session` and `import_media` are in the trusted
    scope only. `engine.capabilities` lists both methods, `media.rename` among the
    commands, and `features.mediaImport: {formats: ["wav", "flac"]}`.

Protocol v0, recording (decided with m5b-engine-record, M5b; the wire details are in
`docs/schemas/protocol-engine-v0.md`):

28. Recording reaches the engine through `ServerOptions::recordPort`
    (`protocol::RecordPort`, implemented by the engine host as `TransportPort` is);
    without one the methods are `not_supported`. Each goes through the command
    thread, honours `expectedRevision` and the idempotency cache, and is in
    `engine.capabilities`' `methods`.
    - `record.arm {trackId, armed}` returns the record state `{recording, committing,
      armed: [trackId], takes}`. Arming is engine state, never a revision. Errors:
      `no_device`, `no_input` (no input open, the track has no `input`, or the open
      input does not cover its channels), `not_found` (no such track on main),
      `invalid_state` (while recording, or a 17th armed track), `invalid_params`.
      Disarming an unarmed track is a no-op. The armed set is cleared by
      `session.open`, pruned at every new head (a removed track, an input cleared
      or no longer covered) and by `engine.select_device` (kept where the new
      input covers the channels). The prune runs before any record method reads
      the set, not only at the engine's next tick, so a `transport.record` after a
      `track.remove`, a `track.set_input` or an undo handled in the same pump sees
      the new head; the transport results and `engine.status` never report a
      track the head no longer arms.
    - `transport.record {enabled}` returns the transport state. `enabled: true`
      needs a running device (`no_device`), an input (`no_input`) and an armed track
      (`nothing_armed`, a new stable code); while recording it changes nothing, and
      while the last recording commits it is `invalid_state` (m6b-commit-off-thread).
      `enabled: false` ends the recording, whose revision follows ("Recording"); playback
      continues; with nothing recording it changes nothing. `transport.stop` ends a
      recording the same way, then stops. `transport.locate` ends it the same way
      (`endedBy` `stop`), then locates and playback continues: a take is one
      contiguous run of the input at one position, so a jump never goes into it.
      The commit's `session.changed` follows.
    - `record.recover_take {takeId, accept, trackId?}`: accepted, a job (since
      m6b-commit-off-thread) answered at once with `{jobId, kind:
      "record.recover_take", state}`; its result is `{revision, takeId}`, `revision`
      as `command.execute` answers it. A repeat answers the same job, and for a take
      committed before a done job with the revision that committed it. The clip goes
      on `trackId` when given, else on the take's own track, or on a new
      track `trk_<takeId>` when its own is gone ("Recording"); rejected, `{takeId,
      trashed: true}` at once. `take_not_found` for a take that is neither pending,
      committed nor trashed (or accepted after a reject), `take_has_no_audio`,
      `not_found` for a `trackId` main does not hold, `invalid_state` for a take
      being recorded or committed. What can be seen without reading the audio is
      refused at once; the rest fails the job.
    - While recording, and until the recording's revision, a request whose new head of main would remove a track being
      recorded or change its `input` (`command.execute`, `plan.apply`,
      `plan.rollback`, `proposal.merge`, `session.undo`, `session.redo`) fails with
      `track_recording`, a new stable code, and commits nothing ("Recording").
    - The transport results and `engine.status` add `recording` (a boolean) and
      `armed` (track ids).
    - `record.changed {recording, committing, armed, loop, takes: [{takeId, trackId,
      startFrame, durableFrames, pass, endedBy?, overflows?}]}` goes to every
      subscribed connection whenever that state changes: arming, a take's first
      frame, each `durableFrames` advance (the take's checkpoint, every 500 ms), each
      wrap of a loop recording (m6b-loop-takes: `loop` is its `{left, right}`,
      otherwise null; `pass` counts from 1) and a take's end, which carries
      `endedBy` and `overflows`. A take can end before the
      recording does: after an overflow `takes` lists the ended take and the new one
      on the same track while `recording` stays true (m6b-overflow-continue).
      `startFrame` is where the take
      lands (`startPosition - recordOffset`), null until its first frame; 64-bit
      values are decimal strings. The server compares the port's record state after
      every request it runs and once per pump, so the engine host's tick needs no
      event code of its own; a revision the host committed in its tick (an early
      end) is published as `session.changed` the same way.
    - `session.sync` chunks and the auth reply carry `pendingTakes: [{takeId,
      trackId, channels, sampleRate, startFrame, endedBy?, overflows?}]` as part of
      the stream position, refreshed when a recording ends and when `committing`
      turns false, when a recover job commits, after a reject and after
      `session.open`.
    - `engine.capabilities` adds `features.recording` (true with a record port;
      `features.loopRecording`, m6b-loop-takes, is true with it) and
      lists `track.set_input` in `commands`. MCP `record_arm` (`record.arm`) and
      `record` (`transport.record`) are trusted-scope tools: recording writes to the
      user's disk and commits a revision. `stop` (`transport.stop`) and `locate`
      (`transport.locate`) stay in the propose scope, but while a recording runs
      they end it and commit it, so a propose credential, which cannot start a
      recording, cannot end one either: they are `scope_denied` for it until the
      recording ends, and reach no port (decided after the security review of
      m5b-engine-record). Stopped, they run as before. A trusted credential and the
      UI's WebSocket token end a recording with them as `transport.record {enabled:
      false}` does. Every other method that ends a recording (`transport.record`,
      `engine.select_device`, `session.open`) is trusted-only already.
    - The realtime channel's legend lists `input:<trackId>` after the graph's
      entities for each armed track, published again (same epoch, earlier indexes
      unchanged) when the armed set changes; frames carry their peak and RMS while
      the transport is stopped and while it plays.

Protocol v0, agent presence (decided 2026-11-15 with m5b-engine-plan-metadata, UI
redesign E-14; the wire details are in `docs/schemas/protocol-engine-v0.md`,
`protocol-events-v1.md` and `protocol-mcp-v0.md`):

29. Every MCP session is an agent. `engine.status` adds `agents: [{id, name,
    transport: "mcp", connected, lastAction, lastActionAt}]`, in the order the
    agents initialized. `id` is `agt_<random hex>`, never the `Mcp-Session-Id`
    (that header is the session's credential and is not shown to other clients).
    `name` is the sanitised `clientInfo.name`. An agent is `connected` from its
    `initialize` until `DELETE /v0/mcp` ends its session or no request with its
    session header (a `ping` counts) has arrived for `agentIdleMs`; a later request
    reconnects it. `lastAction` is the name of the tool the command thread last
    executed for it, `lastActionAt` the server clock's ISO time then; both are
    null before its first tool call. A tool's arguments are never recorded.
    - Event `agent.changed {agent}`, `agent` the entry `engine.status` lists, goes
      to every subscribed connection when an agent connects (initialize),
      disconnects (DELETE or idle), reconnects, or acts (every executed tool call).
      The command thread compares the registry with what it last published once
      per pump, after the requests, so the event follows the tool call's response
      and its `plan.changed`; the expiry runs there too, on
      `ServerOptions::steadyClock`, so tests drive it without sleeping.
    - The registry has its own mutex: the transport threads record `initialize`,
      every request's arrival and `DELETE` (and wake the command thread); the
      command thread records the actions and the expiry. Nothing of it touches the
      audio thread.
    - `engine.capabilities` adds `features.planMetadata: true` and
      `features.agents` (true when a transport port is present, the condition of
      `engine.status`), and `limits.agentIdleMs` and `limits.agentsRetained`.

Protocol v0, clip fades (decided 2026-11-15 with m5b-engine-clip-fades, UI
redesign UR-6, the fade half of E-9; the wire details are in
`docs/schemas/protocol-engine-v0.md`):

30. Fades are document data and need no method of their own: the command
    `clip.set_fade` goes through `command.execute`, a plan step or MCP `execute`,
    so no MCP tool is added. `engine.capabilities` adds `features.clipFades: true`
    and lists `clip.set_fade` in `commands`; `command.list` lists it. `plan.preview`
    shows the clip with `fadeIn`/`fadeOut` absent on the side where the length is
    0. An over-long fade answers `invalid_fade` with the step index, as any
    validation error does.

Protocol v0, DSP load and loudness (decided 2026-11-15 with m5b-engine-load-loudness,
UI redesign E-13 and UR-14; the wire details are in `docs/schemas/protocol-engine-v0.md`,
`protocol-events-v1.md` and `protocol-mcp-v0.md`):

31. `engine.status` adds `load: {average, peak}`, JSON numbers: the fraction of the
    device period the audio callback used, averaged over the last full window of
    one second of device frames, and the largest single callback's fraction in it.
    The driver times every callback with the two clock reads `xruns` already uses
    and feeds `rt::LoadWindow` (atomics only); both are 0 while no device runs and
    before the first window is full, and they restart with the device's start.
    - A loudness meter per ITU-R BS.1770-4 (gating as in EBU R128) runs in the graph
      driver on the master output at the session rate ("Master path", "Click"):
      momentary (400 ms), short-term (3 s) and integrated (gated) loudness in LUFS.
      It lives in `siann-dsp`, is preallocated in `GraphDriver::start()` (rebuilt
      only when the session rate changes) and keeps its state across a graph swap,
      a stop and a device change. While the transport is stopped the span is
      digital silence and is fed as zero energy: momentary and short-term fall to
      minus infinity, the integrated value is untouched (the absolute gate drops
      silent blocks), so neither a locate nor a stop restarts it.
    - `meter.reset_loudness {}` -> `{}` restarts the integrated value through
      `TransportPort::resetLoudness()` (an atomic generation the audio thread reads;
      no queue, no lock). Engine state: no revision, no event, and no `no_device`
      error (the meter belongs to the engine, not the device). It is not an MCP
      tool: a display aid of the user's meter, not session state, and nothing a
      plan needs.
    - The realtime socket carries a second binary frame kind, `"SLUD"` version 1,
      25 bytes: magic, version, i64 engineTimestampMicros and three f32 LUFS values
      (momentary, shortTerm, integrated), little-endian; silence is IEEE-754
      negative infinity. It follows the `"SMTR"` frame on every publisher tick,
      which stays byte-identical. With no realtime subscriber the publisher builds
      and sends no loudness frame and never reads the meter; the audio thread's
      K-weighting still runs, so the integrated value has no holes.
    - `engine.capabilities` lists `meter.reset_loudness` and reports
      `features.load` and `features.loudness`, both true when a transport port is
      present (the condition of `engine.status`).

Protocol v0, agent requests (decided by the maintainer 2026-11-15, human gate
`agent-request-shape`, commit 31a4791; m5b-engine-agent-requests, UI redesign
UR-16 and 4.4; the wire details are in `docs/schemas/protocol-engine-v0.md`,
`protocol-events-v1.md` and `protocol-mcp-v0.md`):

32. SIANN gains no agent runtime: a request is a message the engine hands to an
    agent (item 29) that is already connected over MCP. The threat it must not open:
    a request executes nothing. Its text and context are data for the agent; a plan
    and its approval stay the only way into the document ("Plans", decisions of
    2026-11-15, m5b-engine-agent-requests). Requests are engine state on the
    command thread (`AgentRequestStore`, no mutex): not a revision, not in the
    bundle or the journal, not persisted; an engine restart drops every request.
    - The request object: `{id: "arq_<random hex>", agentId, text, context,
      state, plan?, message?, createdAt}`. `state` is `pending`, `taken`,
      `answered`, `declined`, `cancelled` or `expired`; the first two are open,
      the others closed and final. `plan` (a plan hash) is set when a plan answered
      it, `message` when the agent answered or declined with one. `createdAt` is the
      server clock's ISO time. The field is named `request` everywhere (as
      `plan.status {plan}` names a plan), never `requestId`, which is the envelope's
      idempotency key (items 2 and 5).
    - `context` is stamped by the engine when it queues the request: `{selection:
      {tracks: [id], clips: [id]}, locators, cursor, headRevision}`. Only the
      selection comes from the UI (the engine does not know it); `locators` is the
      head document's locators entity as `session.fetch` returns it (null when none
      is set), `cursor` the transport position as a decimal frame string (null
      without a transport port) and `headRevision` main's head, so a client cannot
      forge them. No audio. The context is data for the agent and is never executed.
    - UI credential only (Scopes v0, credential-bound methods):
      - `agent.request {agentId, text, selection?: {tracks?: [id], clips?: [id]}}`
        -> `{request}` (state `pending`). `text` is 1 to 4,000 characters, counted
        as Unicode code points after decoding well-formed UTF-8 (so at most 16,000
        bytes), and follows the display-text rules of `siann/model/display_text.hpp`
        (no control character other than tab, LF and CR, no bidi formatting
        character, no U+2028/U+2029); otherwise `invalid_request_text` and nothing
        is queued. This differs from a plan's title and intent, which are measured
        in bytes ("Plans"): the gate counts characters, so a request in Chinese
        holds as much as one in English. Selection ids are checked for the ID shape
        only (ASCII `[A-Za-z0-9_-]`, 1 to 64), at most 256 per list, and any other
        member of `selection` or of the params is refused: `invalid_params`. An
        unknown agent, or one that is not connected, is `agent_not_connected`. At
        most `limits.agentRequestsPerAgent` = 16 open requests (pending or taken)
        per agent: the 17th is `agent_busy` and nothing is queued (taken ones count,
        so an agent that takes and never answers cannot grow the table).
      - `agent.cancel_request {request}` -> `{request}` (state `cancelled`);
        `not_found` for an unknown id, `request_not_open` for a closed one.
      - `agent.requests {}` -> `{requests}`: the open requests oldest first, then
        the last `limits.agentRequestsClosedRetained` = 16 closed ones in the order
        they closed, so a client that connects later can show them.
    - MCP credential only, `propose` scope (the UI token gets `scope_denied`):
      - `agent.next_request {waitMs?}` (tool `next_request`) -> `{request}`: the
        calling agent's oldest `pending` request, now `taken`, or `{request:
        null}`. A long poll: with nothing pending the command thread parks the call
        instead of answering (it never blocks, item 15) and answers it as soon as a
        request is queued for that agent, in the pump that queues it, or with
        `{request: null}` once `min(waitMs, limits.agentRequestWaitMs)` has passed
        on `ServerOptions::steadyClock`. `limits.agentRequestWaitMs` is
        `ServerOptions::agentRequestWaitMs` (default 25,000 ms) clamped to at most
        `mcpRequestTimeout` minus 1 s (and at least 0), which satisfies the gate's
        "empty after at most 30 s" and answers before the transport's
        `request_timeout`. `waitMs` is a non-negative integer (`invalid_params`
        otherwise); 0 answers at once. One parked call per agent: a second one
        answers the first with `{request: null}`. A parked call keeps its agent
        connected (item 29's idle expiry skips it); `DELETE /v0/mcp` answers it with
        `{request: null}`. A retry with the same JSON-RPC id returns the same
        request from the idempotency cache; an empty answer is not cached. An empty
        poll does not count as an action (no `lastAction`, no `agent.changed`); a
        delivering one does.
      - `agent.answer_request` (tool `answer_request`) with exactly one form:
        `{request, plan}` (a plan this agent submitted; `answered` with `plan`),
        `{request, message}` (`answered` with `message`) or `{request, decline:
        true, message?}` (`declined`) -> `{request}`. Two forms, none, or a plan
        another client submitted are `invalid_params`; an unknown plan or request
        `not_found`; a request that is closed, or whose addressee is another agent,
        `request_not_open`. `message` follows the text rule above
        (`invalid_request_text`).
      - `plan.submit {..., request}` links the plan it stores to the request, which
        then counts as `answered` ("Plans", decisions of 2026-11-15,
        m5b-engine-agent-requests).
    - Event `agent.request_changed {request}` on every state change (queued, taken,
      answered, declined, cancelled, expired), to every subscribed connection. The
      command thread publishes it after the request's response and its
      `plan.changed`, before the pump's `agent.changed`.
    - Expiry: open requests expire when their agent disconnects (`DELETE`, or idle
      past `agentIdleMs`; a later reconnect does not revive them), when the agent is
      forgotten (`agentsRetained`), and when the served session changes
      (`session.open`, `session.create`), because their context names entities of
      the old session. The closed ring keeps them for `agent.requests`.
    - `engine.capabilities` lists the five methods, `features.agentRequests` (true
      when `features.agents` is) and `limits.agentRequestsPerAgent`,
      `agentRequestTextChars`, `agentRequestWaitMs` and
      `agentRequestsClosedRetained`. New stable codes: `agent_not_connected`,
      `agent_busy`, `invalid_request_text`, `request_not_open`.

Protocol v0, monitoring (m5b-engine-monitoring; the wire details are in
`docs/schemas/protocol-engine-v0.md`):

33. `track.set_monitor {trackId, monitor: "off" | "auto" | "input"}` is a command
    (`command.execute`, a plan, MCP `execute`; no tool of its own, as
    `track.set_input`), listed in `engine.capabilities`' `commands`.
    `engine.status` adds `monitorRoundTripFrames` ("Latency model"), a number, or
    null while no input is open. `engine.capabilities` adds `features.monitoring`,
    true with a record port whose engine has a capture bank. While the transport is
    stopped, a monitored track's meter in the realtime channel reads its input.

Protocol v0, punch, pre-roll and count-in (decided with m5b-engine-punch-count-in,
M5b; the wire details are in `docs/schemas/protocol-engine-v0.md`; semantics in
"Recording"):

34. `transport.set_punch {in, out}` (two booleans), `transport.set_preroll {enabled,
    bars?}` and `transport.set_count_in {enabled, bars?}`: `bars` an integer in
    [1, 8] (defaults: pre-roll 1, count-in 2), omitted keeps the current value,
    anything else `invalid_params`, as is a missing or non-boolean flag. They
    change engine state, never a revision; go through the command thread, honour
    `expectedRevision` and the idempotency cache; answer `not_supported` without a
    transport port and `no_device` without a running device, as `set_cycle` does.
    The transport results (items 18, 26 and 28) and `engine.status` add `punch:
    {in, out}`, `preroll: {enabled, bars}` and `countIn: {enabled, bars}`;
    `transport.changed` carries all five fields (`cycle`, `click`, `punch`,
    `preroll`, `countIn`) and is published when any of them actually changes.
    `engine.capabilities` lists the three methods and `features.punch`,
    `features.preroll` and `features.countIn`, true when `features.recording` is
    true. MCP tools `set_punch`, `set_preroll` and `set_count_in` wrap them one to
    one in the propose scope (they start nothing; `record` stays trusted). The host
    keeps the three states across `engine.select_device`; the punch flags are the
    served session's, written into its checkpoint with the cycle flag, so
    `session.open` takes the opened bundle's.

Protocol v0, track notes (decided 2026-11-15 with m5b-engine-track-notes, UI
redesign UR-17; the wire details are in `docs/schemas/protocol-engine-v0.md`):

35. Notes are document data and need no method or feature flag of their own: the
    command `track.set_notes` goes through `command.execute`, a plan step or MCP
    `execute`, so no MCP tool is added. `engine.capabilities` and `command.list`
    list `track.set_notes` in `commands`. `plan.preview` shows the track without
    `notes` before and with it after (the reverse for `""`). Over-long text, a
    refused character or malformed UTF-8 answers `invalid_notes` with the step
    index, as any validation error does.

Protocol v0, clip mute (decided 2026-11-18 by Fable, delegated by the maintainer,
UI redesign 10.11; m6a-engine-clip-mute, the mute half of E-9; the wire details
are in `docs/schemas/protocol-engine-v0.md`):

36. Clip mute is document data and needs no method of its own: the command
    `clip.set_mute` goes through `command.execute`, a plan step or MCP `execute`,
    so no MCP tool is added (as item 30). `engine.capabilities` adds
    `features.clipMute: true` and lists `clip.set_mute` in `commands`;
    `command.list` lists it. `plan.preview` shows the clip with `muted` absent
    while it is not muted and `muted: true` while it is. A `muted` that is not a
    boolean answers `invalid_params` with the step index, an unknown clip
    `not_found`.

Protocol v0, automation write passes (decided 2026-12-05 by Fable, delegated by
the maintainer; m6a-write-passes; the wire details are in
`docs/schemas/protocol-automation-v0.md`):

37. `automation.arm {targets, mode, trim?}` and `automation.arm_state {}`, the
    events `automation.armed` and `automation.pass_ended`, the gesture target
    `{ref: "bus:<id>", param: "pan"}` (one `bus.set_pan`) and `gesture.end`'s
    `writing` are specified in "Automation", Write modes, items 1 to 3 and 8.
    The two methods run on the command thread through
    `ServerOptions::automationPort` (`protocol::AutomationPort`, implemented by
    the engine host over `PlaybackEngine`); without a port they are
    `not_supported`. They honour `expectedRevision`, and both are in the
    idempotency cache. `automation.armed {armed}` is published to every
    subscribed connection after a request or a pump that changed the arm state
    (an arm, a disarm, or a revision that removed an armed target's entity);
    `automation.pass_ended` follows the `session.changed` of the pass's commit.
    `engine.capabilities` lists both methods and
    `features.automationWritePasses` (whether a port is present); the
    `automation.write_pass` command is in `commands`. Neither method is an MCP
    tool (`kNotMcp`): arming is session state of the person at the console,
    like a gesture.

Protocol v0, take lanes (decided 2026-12-20 by Fable, delegated by the maintainer;
m6b-clip-lane; the wire details are in `docs/schemas/protocol-engine-v0.md`):

38. A take lane is document data and needs no method of its own: `clip.set_lane`,
    and `clip.place` with a `lane`, go through `command.execute`, a plan step or MCP
    `execute`, so no MCP tool is added (as item 36). `engine.capabilities` adds
    `features.clipLanes: true` and lists `clip.set_lane` in `commands`;
    `command.list` lists it. `session.sync`, `session.fetch` and `plan.preview` show
    the clip with `lane` absent while it is 0 and as a number from 1 to 255
    otherwise. A `lane` that is not an integer from 0 to 255 answers
    `invalid_params` with the step index, an unknown clip `not_found`.

Protocol v0, device details and list changes (decided with m5c-engine-device-info;
UI redesign 11.3, E1, E2 and E8 of the UX review's audio setup report; item 38 is
M6b's take lanes):

39. Every `engine.devices` entry (item 22) gains six fields. A client that does not
    know them ignores them; nothing item 22 says changes.
    - `isDefaultInput` (bool): the entry is its type's default input, as JUCE
      reports it; false for `fake`. `isDefault` still means the default output, so it
      stays false on an input-only entry and `current` is chosen as before.
    - `sampleRates` and `bufferSizes` (integers), `outputChannelNames` (strings) and
      `hasControlPanel` (bool): on the entry of the device the engine has open and
      running; null on every other entry, and on all of them while no device runs.
    - `inputChannelNames` (strings): on the entry of the open input (`inputId`, which
      may be the same entry); null elsewhere, and everywhere while no input is open.

    The name lists hold every channel the device has, in device order, so they may
    be longer than `inputChannels` and `outputChannels`, which count the channels
    opened. A running device that does not say (a host without the information)
    leaves the five null. All five are read once, on the main thread, from the one
    device instance `open` made: the listing creates no driver instance for them
    (ASIO allows one), and the audio callback is not involved.

    The event `engine.devices_changed` has no payload beyond the envelope and goes to
    every subscribed connection: the client calls `engine.devices` again, as it does
    after a gap in `seq`. The engine host watches the list through one set of JUCE
    device types it keeps for that (a type is an enumerator, not a driver instance),
    whose listeners run on the main thread's message loop. Notifications are collected
    until 250 ms pass without another, at most 1 s after the first, and are then one
    event, published by the command thread's pump. The engine never polls the list. An
    event says that something about the devices changed, not that the listing differs.
    On macOS JUCE reports devices that come, go or change their streams, but not a
    change of the default device alone. On Windows the event comes from the types
    whose JUCE backend notifies; whether the ASIO type does is not proven, so a driver
    that appears only in the ASIO list may need the list to be read again (checked at
    the `interface-hands-on` gate).
    `engine.capabilities` reports `features.deviceInfo` (true with a transport port)
    and `features.deviceListEvents` (true only while the host watches the list: a
    `SIANN_WITH_JUCE` build on Windows and macOS). It is false in the core-only build
    and on Linux, where JUCE's ALSA backend reports no changes; a client then lists
    the devices again when it needs to. Neither event nor fields add a method; the
    event is not forwarded to MCP clients.
    The event has two more reasons, each raised once by the host in any build,
    watched list or not: the reopen after a driver's control panel or a driver's own
    restart (item 44), and a main-output fallback that starts or ends as a device
    (re)opens (item 46). For the second, what changed is in `engine.status`
    (`device.mainOutput` and `device.outputChannels`), so a client that gets the
    event reads `engine.status` as well as `engine.devices`.

    Not here: whether a type's inputs and outputs are selected separately (the other
    half of E1), and reading the details again after the driver's control panel
    changed them (E4); both belong to `m5c-engine-device-config`.

Protocol v0, MIDI in the document (decided 2026-12-20 by Fable, delegated by the
maintainer; m6b-midi-model; the wire details are in
`docs/schemas/protocol-engine-v0.md`):

40. Instrument tracks and MIDI clips are document data and need no method of their
    own: `track.add` with a `kind`, `track.set_midi_input` and the five
    `midi_clip.*` commands go through `command.execute`, a plan step or MCP
    `execute`, so no MCP tool is added (as items 36 and 38). `engine.capabilities`
    adds `features.midiClips: true` and lists the commands in `commands`;
    `command.list` lists them, and `midi_clip` in the cascades of `track.remove`.
    `session.sync` carries `midiClips` after `automationLanes`, only in a chunk that
    holds some; `session.fetch`, `changedIds` and `plan.preview` name a clip
    `midi_clip:<id>`. A track shows `kind` always and `midiInput` while it has one.

Protocol v0, MIDI playback (m6b-midi-graph, under the same delegation):

41. MIDI clips play without a method of their own. `engine.capabilities` adds
    `features.midiPlayback: true` (MCP: `describe_capabilities`), so a client can tell
    an engine whose instrument tracks sound from one that only stores them.
    `engine.status` adds `midiEventsDropped`, a decimal string since the device
    started: the MIDI events of clips a block had no room for ("MIDI").

Protocol v0, MIDI input (m6b-midi-input, under the same delegation):

42. `engine.midi_inputs {}` returns `{inputs: [{id, name, open, port}]}`, `port` null
    while the input is closed. `engine.select_midi_inputs {ids}` makes `ids` the open
    inputs: the first on port 0 and so on, every other input closed, an empty list
    closing all; an input that stays open keeps its events whatever its new port. It
    answers as `engine.midi_inputs` does. `ids` not a list of distinct strings, or more
    than 8 of them, is `invalid_params`; an id the list does not hold is `not_found`;
    one that does not open is `device_open_failed`. Each refusal changes nothing.
    Neither makes a revision or an event, or needs an audio device; without a port both
    are `not_supported`. `engine.capabilities` lists both and adds `features.midiInput`
    (with a transport port). `engine.status` adds `midiInputs: [{id, name, port,
    midiInboxDrops, midiLateEvents}]`, one per open input, its counts decimal strings
    since it was opened; `midiEventsDropped` (item 41) covers the input's events too.
    MCP: `list_midi_inputs` (propose) and `select_midi_inputs` (trusted, as
    `select_device`: it decides what reaches the user's instruments). The launch option
    `--midi-device fake|system` chooses the inputs: `system`, the default, is the
    platform's and none in a core-only build; `fake` is one input, id `fake`, which
    plays nothing unless `--test-midi-script` gives it a script (item 43). Other tests
    that deliver events build an `EngineHost` in process with a scripted
    `FakeMidiDevices`.

Protocol v0, MIDI recording (m6b-midi-record, under the same delegation):

43. MIDI takes need no method of their own. `record.arm` arms an instrument track on
    its `midiInput` ("MIDI", MIDI recording, for its codes), and `transport.record`,
    `record.changed` and `record.recover_take` handle its takes beside the audio ones.
    Each take of the record state, `record.changed` and `pendingTakes` carries `kind`,
    `"audio"` or `"midi"`; a MIDI take's `channels` is 0 and its `durableFrames` the
    timeline frames its last flushed position record covers. `engine.capabilities`
    adds `features.midiRecording` (true with `features.recording`). The MCP record
    tools return the same state, `kind` included, and no tool is added. The test-only
    launch option `--test-midi-script <file>` plays a JSON list of `{nanos, bytes}` on
    the fake MIDI input from its open.

Protocol v0, device rate, buffer and control panel (decided with
m5c-engine-device-config; UI redesign 11.3, E3, E4 and the other half of E1 of the UX
review's audio setup report):

44. `engine.select_device {id, inputId?, sampleRate?, bufferFrames?}` (item 22).
    `sampleRate` and `bufferFrames` are integers; a non-integer or non-positive value
    is `invalid_params` with nothing changed. Omitted, the method is exactly item 22:
    the session rate with the backend's fallback, the launch buffer size, and a
    failed open leaves the device closed under the backoff. `sampleRate` is the
    device's rate, never the session's: the session rate is invariant, and a device
    at another rate plays through device-side SRC ("Latency model"). An explicit rate
    is asked of the device once, with no fallback to the device's own rate; a backend
    that converts rates itself (WASAPI shared) is still never asked for one and opens
    at the OS mix rate.
    - Refusal. When `sampleRate` or `bufferFrames` is given and the open fails, the
      method answers `device_open_failed` (or the device's own code), and the host
      goes back to the selection that ran before (its id, input, rate and buffer
      size) and opens it, on the device object it had kept closed (no second driver
      instance); `current` marks it again, stopped at the playhead. When nothing ran
      before, or that open fails too, `engine.status` shows `deviceError` and the
      backoff retries that earlier selection. Two cases have nothing to reopen.
      With no device object before (no device at launch), the host goes back to the
      earlier selection without one: `deviceError` shows the refusal and no backoff
      runs until the next selection. While the session's first graph could not be
      built (item 22), nothing is asked of the device: the method answers that
      `deviceError` code and changes nothing, the earlier selection included. A device that opens with another value
      than asked (a driver that rounds the buffer size, ASIO choosing a rate it
      supports) has succeeded: the result and `engine.status` report what it opened
      with. The host remembers an explicit rate and buffer size across reopens, the
      backoff and `session.open`, as it does the input; a later selection without them
      returns to the defaults.
    - Recording. A selection with a rate or a buffer size ends a running recording
      before the device closes, as every `engine.select_device` does (item 28; the
      method stays among those that can end one), also when it is then refused; the
      armed set is pruned as at any selection.
    - Latency. The record offset, the MIDI record offset (one device callback's
      frames), PDC's inputs and `monitorRoundTripFrames` are read from the device as
      it opened, so they follow a new buffer size with no rule of their own ("Latency
      model" is unchanged).
    - `engine.devices`: every entry gains `separateInputOutput` (bool): its type
      selects the input and the output separately (JUCE's
      `hasSeparateInputsAndOutputs`); false for `fake`. It is the type's, known for
      every entry without a driver instance.
    - `engine.open_control_panel {}` opens the running device's control panel. It is
      `not_supported` without a transport port and in a build that shows no panel
      (core-only, macOS, Linux), whatever device runs; then `not_supported` when the
      running device has none (`hasControlPanel` false), and `no_device`, or the
      `deviceError` code when one is set, without a running device. Otherwise it answers `{opened: true}` at once, and the host shows
      the panel from its next tick on the main thread (the JUCE message thread, which
      the driver's COM object needs). A modal panel holds the command thread until it
      closes; the audio callback runs on the driver's thread and never waits for it.
      When the panel returns asking for a restart, or the device restarts itself
      (ASIO's reset request), the host stops the driver, reopens the same selection
      at the driver's own buffer size and rate (the panel's changes win: no session
      rate and no rate the selection chose is asked first), remembers the size and
      the rate it reports as the selected ones, and raises `engine.devices_changed` (sent for this reason whether or not
      the list is watched); `engine.status` and the entry's details then show the new
      values. A recording running then ends as at a device change. The method goes
      through the command thread, honours `expectedRevision` and the idempotency
      cache, and is trusted/UI only: MCP has no tool for it (`kNotMcp`: a driver's
      control panel needs a desktop window). macOS has no engine panel: the app opens
      Audio MIDI Setup (`m5c-ui-setup-complete`).
    - `engine.capabilities` lists `engine.open_control_panel` in `methods` and adds
      `features.deviceConfig` (true with a transport port) and
      `features.deviceControlPanel` (true in a `SIANN_WITH_JUCE` build on Windows).
      MCP's `select_device` tool passes `sampleRate` and `bufferFrames` through.

Protocol v0, plan preview (m5c-engine-audition-ticked; the design is in "Proposal
audition (A/B)", decisions of 2026-12-21):

45. `audition.preview {plan, steps?}` -> `{heard: "preview", plan, steps}` hears the
    ticked steps of a `validated` plan (`steps`: 0-based step indexes, absent for
    every step; the answer lists them sorted). Errors: `audition_unavailable` (no
    audition port), `not_found`, `invalid_state`, `plan_stale` (with its data, as
    for approval), `invalid_params`, `audition_budget_exceeded` and the new stable
    code `audition_step_dependency` with `step` and `data: {step, error}`.
    `session.inspect.heard` is `"preview"` while a preview is heard, and the event
    `audition.changed` is `{heard: "preview", plan, steps}` then (`{heard}` alone
    for main or a branch). A preview that ends outside a request (its connection
    or MCP session ended, or a commit of the engine host left its plan stale)
    publishes `audition.changed {heard: "main"}` in that pump.
    `engine.capabilities` adds `features.auditionPreview` (true with an audition
    port) and lists the method. The MCP tool is `audition_plan`, `trusted`
    (Scopes v0). The method changes no plan and no revision: no `plan.changed`, no
    `session.changed`.

Protocol v0, input levels, test tone and main output pair (decided with
m5c-engine-io within its acceptance; UI redesign 11.3, E5, E6 and E7 of the UX
review's audio setup report; the numbers below are the engine's constants, which the
maintainer may change without a protocol change):

46. Three methods of engine state: none is a revision, none is in the document, the
    bundle or the journal, and each goes through the command thread like
    `transport.set_click`.
    - `engine.set_main_output {first}` -> `{mainOutput: {first, wanted}}` (E7). `first`
      is a 0-based device output channel and the main pair is `first, first + 1`; a
      non-integer or negative `first`, one above 255, or another field, is
      `invalid_params`, and without a running device the method is `no_device`. 255
      is the engine's limit on a first channel (`GraphDriver::kMaxOutputFirst`, what
      a test tone request carries; `protocol::kMaxOutputFirst` is the same number):
      the server compares the JSON number with it before converting, the host
      refuses a first above it again, the driver stores one outside 0 to 255 as 0,
      and every check of a pair against the opened outputs subtracts from the
      output count and never adds to `first`, so no value from a client can
      overflow on its way to the audio thread. Decided by Fable, delegated by the
      maintainer, 2026-12-22 (security review): the bound is the driver's 255 and
      not the 32 outputs the host asks for, so that the ask can grow without a
      protocol change; a refused `first` leaves the wanted pair as it was. `wanted`
      is what was asked
      (default 0) and is kept, as the click is, across device selection, a reopen or
      the backoff and `session.open`. The host opens every output the device has (it
      asks up to 32, as it does inputs; a backend opens the ones it has), and the
      effective pair is `wanted` when `wanted + 1` is below the outputs opened, else
      0: `first != wanted` is the reported fallback. A fallback that appears or
      clears on a (re)open raises one `engine.devices_changed` (item 39's second
      extra reason: in any build, and the change is in `engine.status`'s
      `device.mainOutput` and `device.outputChannels`). `engine.status.device`
      and `engine.select_device`'s result gain `mainOutput {first, wanted}` and
      `outputChannels` (the outputs opened). The graph still renders two channels;
      the driver writes them to the pair and silence to every other output channel.
      A change while the device runs reaches the audio thread through an atomic and
      fades the old pair out and the new one in (the driver's `fadeFrames` each), so
      it never clicks. The click and the count-in follow the pair (they are added
      to the rendered pair).
    - `engine.test_tone {first, channels?}` -> `{first, channels, durationMs}` (E6).
      A sine of `kTestToneHz` 440 Hz at `kTestToneDbfs` -20 dBFS peak on `channels`
      outputs from `first` (`first` bounded as the main output's): `channels` is 1
      or 2, 2 when left out (the pair `first, first + 1`), and anything else is
      `invalid_params`. Decided by Fable, delegated by the maintainer, 2026-12-22:
      the accepted audio setup (E6) has a Test button on every output row, a mono
      row included, and a pair-only tone could never sound the last output of a
      device with an odd count; a Cubase user expects each bus, mono or stereo, to
      be testable, so the tone takes the row's width. A mono tone has the same
      peak on its one channel. `channels` is part of the method as it first ships,
      so `features.testTone` covers it and no feature is added. The tone is
      `kTestToneMs` 1000 ms long at the device rate, with a
      linear fade of `kTestToneFadeMs` 10 ms at each end. The graph driver adds it
      to the device output buffer after the master (after device-side SRC, at the
      device rate) and stops it by itself, so it never passes the graph, the
      capture bank or a recorder, a write pass or the offline renderer; nothing of
      it is in a render. Refused with `no_device` without a running device,
      `invalid_params` for channels the device did not open (and for a bad
      `first` or `channels`), and `invalid_state` (the record methods' code) while a recording
      runs or its takes are being committed. A recording that starts while a tone
      sounds stops the tone, and the tone's fade-out (at most `kTestToneFadeMs`,
      from the device block after the request) overlaps the first frames of the
      take at the device output: the capture does not wait for it. The tone is
      still never in the take's signal path (it is added after the graph, the
      capture bank and the recorders), so a take holds none of it unless a
      microphone or a loopback cable brings those last `kTestToneFadeMs` of it back
      from the device output, as it would any sound in the room. Decided by Fable,
      delegated by the maintainer, 2026-12-22: the alternative, holding the capture
      back until the fade has ended, would move the record position, the punch,
      pre-roll and count-in arithmetic and the take's start by a fade that depends
      on the device's block size, and would make record wait on the audio thread;
      a Cubase user expects record to start where it was asked, and cutting the
      tone without a fade would put a click at the device output instead. The
      tone is a check made in the audio setup dialog, not a signal of the session. A
      second request while one sounds fades the first out and starts again on the
      new channels.
    - `engine.input_meters {enabled}` -> `{enabled, channels}` (E5). Asked per
      connection; the server counts the connections that asked, and a connection's
      close counts as `enabled: false`. While one has asked and an input is open,
      `meters.legend` carries `device_input:<n>` for every open input channel (`n`
      0-based, the index into the input entry's `inputChannelNames`), one mono entry
      each, after the `input:<trackId>` entries and published again with the same
      epoch, so the graph's and the armed tracks' indexes do not move. Each frame
      carries the peak (the loudest since the previous frame) and the RMS (the newest
      device block) at the device input, as item 28's input meters; an armed track's
      own meter is unchanged by it. When the last asker leaves, the entities leave the
      legend and the audio thread stops metering. The meters start from silence
      whenever they are switched on and whenever a device (or another input)
      starts: no peak or RMS of an earlier run or of the device before is shown
      again. A device change or `session.open`
      keeps the askers and publishes the legend for the new channel count. Without an
      open input the request is accepted with `channels: 0`. `enabled` is a boolean;
      another field is `invalid_params`; it needs no running device.
    - `engine.capabilities` lists the three methods and adds `features.mainOutput`,
      `features.testTone` and `features.inputMeters` (true with a transport port that
      serves them). MCP has no tool for any of them (`kNotMcp`): the input levels
      are a display aid of a UI, the tone is an audible check for the person at the
      speakers, and which sockets the speakers are on is the user's hardware.
    - The shipped fake device has two outputs, so `--fake-outputs N` (launcher,
      item 17) gives it up to 32 for tests of a main pair other than the first two
      and of a tone on one channel. Decided by Fable, delegated by the maintainer,
      2026-12-22: without it no test against the real engine executable could show
      a non-default pair working, only its fallback.

Protocol v0, take audition (decided by Fable, delegated by the maintainer,
2026-12-27; the design is in "Proposal audition (A/B)", the decision of that day):

47. `audition.take {trackId, lane}` -> `{heard: "take", trackId, lane}` hears the
    take on lane `lane` (an integer from 0 to 255; take N is lane N - 1) of track
    `trackId` in place of the chosen one, replacing the side heard. There is no
    method to stop it: `audition.hear {side: "main"}` ends it, as it ends a
    preview. Errors: `audition_unavailable` (no audition port), `invalid_params`,
    `not_found` (no such track, or no take clip on that lane),
    `audition_budget_exceeded`. `session.inspect.heard` is `"take"` while a take is
    heard, with `take: {trackId, lane}` beside it, and the event
    `audition.changed` is `{heard: "take", trackId, lane}` then; another take is
    a change, the take already heard is none. A take audition that ends outside
    a request (its connection or MCP session ended, or a commit of the engine
    host moved main's head) publishes `audition.changed {heard: "main"}` in that
    pump; one that a request's commit ends publishes it after that request, as
    every change of the side heard. `engine.capabilities` adds
    `features.auditionTake` (true with an audition port) and lists the method. The
    MCP tool is `audition_take`, `propose` (Scopes v0). The method changes no
    plan and no revision: no `plan.changed`, no `session.changed`.

## Plugin editor windows

1. Every plugin gets a generic parameter UI in the web frontend; agents use the same
   parameter list.
2. Desktop: the engine opens native editors from its main thread (helper app on
   macOS; owner window set to the Electron window on Windows).
3. Later and separate: streaming a native editor window to a remote browser (capture,
   encode, draw to canvas, forward input). This is a product feature with known
   limits (input injection, macOS permissions, Wayland, HiDPI, 50–100 ms latency), not
   a guarantee of remote plugin control.

## Proposal audition (A/B)

- Only one proposal branch can be auditioned at a time.
- Auditioning compiles the branch document into a graph and swaps it in like any
  structural change.
- Only the live graph exists. Switching A/B is an ordinary structural transition
  (duck-and-swap): unchanged slots keep their instances through the instance table,
  and slots the branch adds or changes are instantiated from their state blobs at
  the switch. The branch not being heard keeps only its document and state blobs,
  never a cached runtime graph. Instantiation is bounded by a configurable memory
  and CPU budget; if the budget is exceeded, audition is refused with a reason.
- Transport and playhead are shared; automation follows the auditioned branch.

Decisions of 2026-11-05 (m3-audition):

- One side is heard: main or one open proposal. Auditioning another proposal
  replaces the one heard. Edits that end while a proposal is heard (fader
  gestures) commit onto that proposal's branch; main commits made meanwhile do
  not change the sound until main is heard again. Merging and discarding go
  through the auditioner: discarding the heard proposal returns the sound to
  main, and merging it makes main heard at once, playing the merged head (no
  recompile when the documents are equal); gestures commit onto main again. A
  refused merge (`branch_conflict`) keeps the proposal heard. If the heard
  branch is closed on the session directly instead, a gesture that ends before
  main is heard again is refused with `audition_not_found` and commits nothing
  (the sound returns to main's value for that parameter); hearing main
  recovers.
- M3 budget stand-in. Until the instance table and plugins exist (M4), the cost
  of a switch is estimated from the document before anything is allocated:
  memory is the bytes of the disk-stream rings the switch would create (per
  track whose stream cannot be reused: 2 ring slots × ring frames, rounded up to
  a power of two, × channels × 4 bytes), CPU is the node count of the compiled
  graph. Both limits default to unlimited. A refusal
  is `audition_budget_exceeded` with the bytes or nodes needed against the
  budget, and changes nothing (the live graph, the compile count and the streams
  stay as they were). An unknown or closed proposal is `audition_not_found`.
  Per-plugin instantiation cost replaces the node count with M4.

Decisions of 2026-12-21 (m5c-engine-audition-ticked): hearing a plan's ticked
steps before approval (UI redesign spec, 11.3).

- A third side can be heard: a transient preview of a plan that waits for review
  (`validated`), whole or with some of its steps. It is not a proposal branch.
  Proposing (`plan.propose`) needs an approved plan and journals a branch
  revision that outlives a discard and a restart; a preview must leave nothing
  behind, so it has no branch and no revision.
- The preview document is `prepareTransaction` of the ticked steps, in the plan's
  order, on main's head, after the plan's staleness check (`plan_stale`). The
  head, not the plan's base revision, because `plan.apply` commits on the head:
  what is heard is what applying those steps would give, also when an entity
  outside the plan moved since the base. The steps are 0-based indexes; absent
  means every step (unlike partial approval, the full set is allowed).
- Nothing touches the history, the journal or the plan store: no branch, no
  revision id consumed, no change of the plan's state or of the store's
  generation, no `plan.changed`. The plan keeps its hash and stays `validated`.
  Preview is not a plan state.
- A ticked step that does not apply without an unticked one (a `clip.place` on a
  track an unticked `track.add` creates) is refused with
  `audition_step_dependency`: `step` and `data.step` are the original index of
  the first ticked step that fails, `data.error` that step's command code. It is
  only that when a step is left out and the whole plan applies on the head;
  otherwise (every step ticked, or a plan that does not apply on the head as a
  whole) the preview answers the command's own error with the plan's step index,
  as `plan.apply`'s commit would. The other refusals: `not_found` (unknown plan), `invalid_state` (the plan is not
  `validated`), `invalid_params` (steps empty, repeated, out of range or not
  integers) and `audition_budget_exceeded`, as for a branch. A refusal changes
  nothing, the side heard included.
- The preview is heard like a branch (the switch is the same structural
  transition, under the same budget). It ends, and main is heard, on
  `audition.hear {side: "main"}`; it is replaced by hearing a branch or by
  another preview; it ends when the plan leaves `validated` (approve, reject,
  partial approval), when the connection that started it closes (the UI
  socket, or the MCP session by DELETE or idling), on `session.open` and
  `session.create`, and with the process.
- A main commit while previewing derives the preview again from the new head;
  if the plan is then stale, or the ticked steps no longer apply, the preview
  ends and main is heard. Gestures that end while a preview is heard commit onto
  main (there is no branch to commit onto), and the preview follows that commit.
  A gesture starts from the preview's value, and a cancelled gesture or one whose
  commit is refused returns to it, so what is heard stays what applying the
  ticked steps gives; its target must exist on main. A write pass opened while a
  preview is heard takes its start value and its Trim reference from the
  preview too, and commits onto main ("Automation", Write modes, item 4).
- Who may start it: the person's client, by the rule that governs approval. The
  UI token may; the MCP tool `audition_plan` is `trusted`, as `approve_plan`
  is, and `scope_denied` under `propose`. `audition.hear` stays `propose`, so an
  agent can end a preview but not start one. Nothing reaches the document
  without approval: review before apply is unchanged.

Decided by Fable, delegated by the maintainer, 2026-12-27 (take audition):
hearing one take of a track without choosing it (UI redesign spec, 3.5; the
arrange mockup's `takes-a` draws a listen button on every take lane, as Cubase's
lanes have).

- A fourth side can be heard: one take of one track. A take is a lane of a
  track (`Clip.lane`, "siann-model", M6b take lanes), and the take heard is
  chosen by muting (`clip.set_mute`), so the only way to hear another take was to
  commit a revision, or to submit a plan and preview it, which leaves the plan in
  the store and in the Plans tab. A take audition leaves nothing: no revision, no
  plan, no journal line, no revision id used, no change of the document, of the
  plan store or of its generation, no `session.changed`, no `plan.changed`.
- The document heard is main's head with the take chosen, by the rule of
  choosing a whole take (UI redesign 3.5, (b)). The clips are the track's audio
  clips whose position is in the audio domain (the app draws no other take). A
  take clip of the lane is one that overlaps in time (start < other end and other
  start < end) a clip of the track on another lane. Every take clip of the lane
  is heard unmuted, and every unmuted clip of the track on another lane that
  overlaps one of them is heard muted; the lane's clips that are not take clips,
  and every other track, are heard as they are. The document is
  `prepareTransaction` of those `clip.set_mute` steps on the head, so it is the
  document choosing the take would commit, and it is valid by construction. A
  take that is already the chosen one gives the head's own document: it is
  heard all the same (the side heard is the take), and the sound does not change.
- It is heard like a branch and a preview: the document goes to the playback
  engine (`PlaybackEngine::update`), so the switch is the ordinary structural
  transition (duck-and-swap on the audio thread, the graph compiled and its
  streams prefilled off it, the old graph retired through the butler), under
  the same budget (`audition_budget_exceeded`, nothing changed). Nothing new
  runs on the audio thread, and nothing allocates or locks there. Transport and
  playhead are shared and are not touched: hearing a take neither starts nor
  stops playback, as hearing a branch does not.
- One side is heard at a time. Hearing a take replaces a branch, a preview or
  another take heard; hearing a branch or a preview replaces the take.
- It ends, and main is heard, on `audition.hear {side: "main"}`; on any commit
  on main (an edit, choosing a take, a gesture's commit, an undo or redo, a
  merged proposal, a recording's or an import's commit by the engine host): the
  take heard was derived from a head that is no longer main's, and an edit is the
  person saying they are done listening. A commit on a proposal branch does not
  end it. It also ends when the connection that started it closes (the UI socket,
  or the MCP session by DELETE or idling), on `session.open` and
  `session.create`, and with the process. Unlike a preview it does not follow
  main's commits: the rule "it stops when the user edits" is simpler to predict
  than a take that follows some edits and ends on others.
- Gestures that end while a take is heard commit onto main, which ends the
  audition. A take changes no parameter a gesture moves (only clip mutes
  differ), so a gesture starts from and returns to main's values.
- Refusals, each changing nothing, the side heard included: `invalid_params`
  (`trackId` missing or not a string, `lane` missing or not an integer from 0 to
  255, another param), `not_found` (no track `trackId`, or the track has no take
  clip on that lane), `audition_budget_exceeded`, `audition_unavailable`.
- Who may start it: any client. The UI token may; the MCP tool `audition_take`
  is `propose`, as `audition` is: it changes only what the person hears and
  leaves no trace, and an agent that compares takes before it proposes a comp is
  a use we want. It mutates nothing, so it does not need `trusted`.

## Session bundle

```text
MySong.siann/                    a directory
  session.json                   latest checkpoint, JCS canonical JSON
  journal.ndjson                 append-only WAL, all revisions (no rotation in M1)
  lock                           {pid, startedAt}, held exclusively while a process serves
                                 the bundle; a lock whose pid is dead is taken over
  media/recording/               in-progress takes and their manifests
  checkpoints/                   older checkpoints (bounded)
  media/<sha256>.<ext>           content-addressed audio and MIDI files
  media/originals.json           original file names and paths for relink
  blobs/<sha256>                 plugin states and other binary data
  peaks/<sha256>.peaks           peak pyramids (regenerable)
  renders/<name>.wav             offline renders (regenerable; never touched by rollback)
  trash/                         unreferenced takes, purged only on request
```

- The lock (m5-engine-sessions-devices): `Session::create` and `Session::open` create
  `lock` exclusively (`O_CREAT | O_EXCL` on POSIX, `CREATE_NEW` on Windows) with
  `{pid, startedAt}` as JSON and remove it when the `Session` is destroyed, so a
  second `Session` on the bundle, in this process or another, throws `SessionError`
  `session_locked`. A lock that exists is read: an unparseable one, or one whose pid
  is not a live process (POSIX `kill(pid, 0)` failing with `ESRCH`; Windows
  `OpenProcess` failing or `GetExitCodeProcess` not `STILL_ACTIVE`), is removed and
  the exclusive create tried once more. A crash leaves the file; the next open takes
  it over. `siann-cli info` and `verify` on a bundle an engine serves answer
  `session_locked` too. A reused pid keeps a stale lock alive until that process
  ends; the user removes the file by hand then.
- Atomic writes everywhere (temp + rename). Version field and migration functions
  for every format change. The checkpoint's document is `siann.session_document.v7`
  since m6c-groups-vca (v2 from m5-ui-engine-loop-click, v3 from
  m5b-engine-buses-sends, v4 from m5b-engine-markers, v5 from m6a-lanes, v6 from
  m6b-midi-model); a v1 to
  v6 checkpoint and journal records of those versions are read through the
  migrations of "siann-model", the checkpoint is rewritten as v7 at the next
  checkpoint, and
  the journal records stay as written.
- The checkpoint may carry `transport: {cycle: <bool>, punch: {in: <bool>, out:
  <bool>}}` (each absent means false; the schema stays `siann.checkpoint.v1`, whose
  reader ignores it in older builds). It is written with every checkpoint write,
  not when a flag is toggled, so a reopened session has the cycle and punch state of
  its last checkpoint; `session.open` takes both from the checkpoint. The click,
  pre-roll and count-in states are not stored.
- Missing media is reported on open with relink by hash.
- A zip container is used only for exchange (alongside DAWproject), never as the
  working format.

## Frontend

- TypeScript, one codebase for the Electron renderer and remote browsers.
- Messages, the banner and the dialogs (m5c-ui-feedback-window; UI redesign 11.1).
  Messages are at the lower edge of the project area in four kinds (assistant, done,
  notice, error): what happened, what to do, then the code small; an error stays until
  it is closed, and the last 50 of the run are in the status bar's Messages list. While
  the engine is away the banner says "The audio engine stopped responding" with a
  sentence built from what the window had at the loss (`model/loss-report.ts`: nothing
  in flight is kept, since a revision seen in `session.changed` or a result is durable,
  item 11; an unanswered request that commits a revision, or an open gesture, may be
  missing; a recording is kept to the last checkpoint; a running export or import did
  not finish), the countdown of the shell's
  `siann:engine:state`, and Retry (`siann:engine:retry` in the shell,
  `SessionClient.reconnectNow()` in a plain tab). What `session.undo` can take back is
  never asked about: the done message offers Undo while that action's revision is the
  head (`model/undo-offer.ts`); a question (`dialog.dlg.ask`) is asked only before what
  cannot be undone, with the safe button the default and Enter never pressing the other.
- Framework: React, decided at the start of M5 (ADR-0019, 2026-11-09). The read
  model is framework-free TypeScript that React reads through
  `useSyncExternalStore`; the Canvas/WebGL surfaces are imperative classes
  outside React state; the renderer is bundled by esbuild and type-checked by
  `tsc`.
- UI strings come from typed catalogs in `renderer/i18n` (en, zh-Hant, zh-Hans;
  no i18n library); the locale follows `navigator.languages` with a stored
  manual override (`siann.locale`); `<html lang>` is zh-TW or zh-CN for the
  Chinese locales; dB, pan, positions and the letters M, S, R, W, e are
  locale-independent. Details: `2026-11-13-siann-ui-redesign.md` section 6.
- Timeline, waveforms, automation and meters are drawn with Canvas/WebGL.
  Waveforms come from the engine's peak pyramids (Protocol v0 item 23), fetched
  once per `contentHash`; the timeline draws the level whose bins are the widest
  that still fit a pixel at the current zoom.
- The timeline issues exactly one `command.execute` per finished gesture, with
  `expectedRevision` = the snapshot's revision (item 2): a drop ends in `clip.move`
  (with `trackId` when the clip changed track), a trim handle in `clip.trim` (the
  left handle adds a `clip.move` by the same frames in that one `command.execute`,
  so the audio stays where it was on the timeline), a placement in `clip.place`
  with a clip id the renderer picks as `clp_<random hex>` (ids are client-chosen
  for pure commands; `already_exists` is retried with a new id), delete in
  `clip.remove`; a `revision_mismatch` answer is shown and the gesture discarded,
  the model follows `session.changed` (structural edits are never optimistic,
  siann-protocol consistency rules). Positions are audio-domain sample frames as
  decimal strings; a drag snaps to a non-negative position and a trim to
  `[0, media.frames]` with a length of at least one frame.
- Media (m5b-ui-media, m5c-ui-media-meter; UI redesign UR-5, 3.2, 11.1): the
  right zone's Media tab lists the document's media with a waveform drawn once
  from the media's peaks, the name, length, channels and use count ("Unused"
  for media no clip plays; the sample rate column is gone, the engine converts
  at import), filtered by a search field and by All / Unused; `Ctrl+P` and the
  event display's context menu open it. One row is selected at a time, and the
  tab's footer names it and holds Insert at cursor (`Enter`: one
  `command.execute`, `clip.place` at the transport's position on the selected
  audio track, or `track.add` named after the media and `clip.place` without
  one), Rename (`F2`, `media.rename`; a double-click on the name too) and
  Remove (`media.remove`, enabled only for media no clip uses, its reason
  written beside it otherwise); the keys are the right zone's while the tab
  shows a selected row. Dragging a row to the event display places a clip
  (`clip.place`, one revision). Files dropped from the OS on the event display
  or on the tab, or chosen by the tab's Import (the shell's file dialog,
  `window.siann.media.choose`), each start one
  `media.import {path, clientImportId}` job, polled with `job.status`, the
  path coming from the preload bridge (`webUtils.getPathForFile`), never from
  the renderer; a file whose extension `features.mediaImport.formats` does not
  list is refused before any request with a sentence naming the formats.
  Files chosen with Import or dropped on the tab open the import options
  dialog first: media list only, on the selected audio track from the
  transport's position one after another, or each on a new track named after
  it at the transport's position; "Remember my choice" keeps the option in
  localStorage (`siann.import.v1`) and skips the dialog unless the kept option
  cannot apply, and the Project menu's Import Audio Files… (`media.import`)
  always shows it. A drop on the event display keeps its gesture and asks
  nothing. While a file imports its row shows its name and a progress bar; a
  failed job removes it and raises one sentence per engine code from the
  catalogs, never the code alone. The placements of one import (a drop on the
  event display, or the dialog's two placing options) are one
  `command.execute` sent after every import of it is `done` or `failed`, with
  `expectedRevision` the head once the read model reached the last job's
  revision: a `track.add` per new lane and a `clip.place` per file, so one
  undo removes every clip and track the import placed, and the media stay
  (each file's `media.add` is its own revision, Jobs v0, import; a truly
  single undo needs an engine batch import, not in M5c). A refusal places
  nothing and is one message naming the files. Content the session already
  holds ends `existing` with no revision, and its clip is placed with the
  `mediaId` the job returns. Import and the drops exist only with the preload
  bridge (not in a plain browser tab) and only while the engine lists
  `media.import`; without it nothing of the Media tab is in the DOM and its
  box stays empty (UI redesign 3.0). While a proposal is heard the edit guard
  holds all of it (UI redesign 4.5 C5): a drop sends nothing and raises a
  toast with the guard's reason, Import, a row's drag, Insert, rename and
  Remove are disabled with that reason, and an import that began with main
  heard places no clip. The engine side, `media.import` (Jobs v0, import) and
  `session.create` (Protocol v0 item 27), exists since
  m5b-engine-project-media.
- Meter tab and DSP panel (m5b-ui-meter, m5c-ui-media-meter; UI redesign 5.3,
  11.1): the Meter tab's master wells fill the tab's height on the
  MixConsole's scale, with the peak value, the short-term loudness large with
  a bar on -30 to 0 LUFS and the target's line, momentary and integrated
  under it, the target (-14, -16 or -23 LUFS) and the line comparing the
  integrated value with it, all written from the animation frame, never
  through React. The target, "reset when playback starts" (on by default) and
  the peak-hold choice (1.5 s or until reset, for every meter) are kept in
  localStorage under `siann.meter.v1` and never reach the engine; reset on
  play is the client sending `meter.reset_loudness` and clearing the peak and
  hold lines when the transport goes from stopped to playing, and Reset does
  the same at a click. The top bar's DSP load is a button that opens a panel
  with the average and peak load of `engine.status`, the dropout count
  (`xruns`, which the status bar keeps too), the device, buffer and latency,
  and Audio settings… (Studio Setup); the bar turns the warning colour above
  80 % average load and the error colour once the xruns rose since the panel
  was last open. The engine has no xrun reset, so the panel has no zero
  button.
- Projects and audio setup (m5b-ui-project; UI redesign UR-4): New, Open
  (`session.open {path}`), the last ten bundles and Save (`session.save`) are
  key commands (`Ctrl+N`, `Ctrl+O`, `Ctrl+S`) and items of the application
  menu; New, Open and the recent list exist only with the preload bridge (a
  plain browser tab has none), Save and Studio Setup need only the engine.
  Since m5c-ui-start-projects (UI redesign 11.1) New is the start view's form:
  `session.create {path, name}` on the path the shell made from the folder and
  the name, then, only when the tempo is not 120 and the engine lists the
  command `session.set_tempo`, one `command.execute [session.set_tempo]` with
  `expectedRevision` the create's revision, then `session.save`, so a new
  project opens without the saved mark. The create's answer names the new
  session (`sessionId`), and the client adopts it only from the engine's
  `session.opened` event, which may come after that answer: the tempo and the
  Save wait until the client names it (at most a few seconds), or the engine
  would refuse them (`session_mismatch`); the saved mark keeps a Save made
  for the project being served across that session's one epoch, so the menu
  says "Saved" at once. `session.create` takes no tempo and
  UI redesign 11.3 adds no engine work, so the tempo is that one command (and
  one undo step). A create the engine refuses sends nothing more; a tempo it
  refuses leaves the new project open with a toast. `project.new` over the
  start view puts the focus in the form's name field, and with a project open
  it closes the project first. Close Project (`project.close`) sends
  `session.open {path: scratch}` when the scratch bundle exists, else
  `session.create {path: scratch}`, then tells the shell (`closed()`), which
  makes the scratch bundle current; the start view returns. The next launch
  still opens the bundle opened last (the record's first entry). Close Project
  and New with a project open are declined while recording or committing.
  The window follows `session.opened`: a session epoch in the session client
  (bumped by `session.opened`, by an event that names another session, and by
  the auth reply of a re-authentication that a `session_mismatch` forced when
  it names another session than the one held, since the engine answers
  requests before it sends a pump's events and that event is then lost with
  the closed socket; not by any other reconnect) drops the old session's
  selection and view. A `session.create` or `session.open` whose answer was
  lost to that re-authentication is asked again from the idempotency cache
  without running (`expectedRevision: "r0"`; Protocol events v1, "Client read
  model"), so the start view never shows a refusal over a project the engine
  serves. The saved mark
  is the renderer's: its baseline is the head revision at the first sync, at
  every epoch and the revision `session.save` answers. Studio Setup lists
  `engine.devices` by driver kind and by `name` (an id is never shown), sends
  one `engine.select_device` per choice, at once, and shows `engine.status`
  (m5c-ui-device-choice; UI redesign 11.1). Its controls are locked while a
  device opens. A refused selection sends the previous device again when one
  ran, and the dialog names both and gives the reason in words. Choosing while
  recording asks first, because `engine.select_device` ends the recording.
  Since m5c-ui-setup-complete the rate and the buffer size are chosen there
  too (UI redesign 11.1), and every selection the app sends for a device
  carries that device's remembered `sampleRate` and `bufferFrames`
  ("Process model", the kept audio device). A rate or a buffer size the user
  chooses for the running device and that the device refuses sends nothing
  more: Protocol v0 item 44 has already reopened what ran, its rate and buffer
  size included, and a selection of it without values would reset them to the
  defaults. The record is unchanged (the refused value was never written, and
  the values that run stay remembered), and the dialog names the device and
  the value refused ("could not run at 1024 samples") and says the device runs
  as before, or nothing when the host could not reopen it (its backoff retries
  what ran). When a selection of another device that carried remembered values
  is refused, the app sends the same selection once more without them (item 44
  has already reopened what ran, so a second `engine.select_device` of the
  previous device would reset its values). If that opens, the values were the
  cause: they are dropped from the record and the device stays open. If it is
  refused too, the device is the cause: the values are kept and the refusal
  path above runs, going back to the device that ran with its own remembered
  values. Retry of that refusal, or of a start-up notice, is the same device
  choice again: it carries the remembered values as remembered, never as
  values the user chose, so the rule above holds for it (a value refused while
  the selection without it opens is dropped, the device stays open and is
  kept, and no refusal is shown). Retry of a refused value the user chose
  asks that value again. A media code or `disconnected` drops nothing. After `engine.open_control_panel` sent from Studio Setup,
  when the same device runs with another rate or buffer size at the following
  `engine.devices_changed` (the host reopened it at the driver's values), those
  values become the device's remembered ones, so the next start does not undo
  the panel. The Control Panel button shows only while the running entry's
  `hasControlPanel` is true and the engine lists `engine.open_control_panel`
  with `features.deviceControlPanel`, and takes no space otherwise; on macOS,
  in the Electron app only, the button reads "Audio MIDI Setup…" and the shell
  opens that application.
- The device at connect (m5c-ui-device-choice): once per engine connection the
  renderer reads `engine.devices`, `engine.status` and the kept choice
  ("Process model") and sends at most one selection, unless it is refused:
  - A kept choice that is listed is selected, only when it is not what runs, so
    a reconnect to the same engine changes nothing; since m5c-ui-setup-complete
    it is also selected when the running device's `sampleRate` or
    `bufferFrames` differs from a value the record remembers for it. After an
    open that succeeded with another value than asked (item 44: a driver that
    rounds), that remembered value is dropped, so a reconnect sends nothing
    again. The first-start and fallback selections (SIANN's own) carry the
    remembered values of the device they open and write nothing. A kept output that is not
    listed leaves the engine on its default under the first-start rule, and a
    kept input that is not listed leaves the output without an input; the
    window says which device is missing.
  - Without a kept choice (the first start) the engine stays on its default
    output, and on Windows and Linux an input of the same kind is opened with
    it: an input-only entry marked default, else the output itself when it has
    inputs or is an ASIO driver, else the first input-only entry. On macOS the
    same input opens at the first record enable or monitor, so the system asks
    for the microphone when the user wants to record.
  - A refused input is dropped with one more `engine.select_device {id}`, so the
    output runs. A refused output goes back to the device that ran.
  - Nothing is sent while the engine records, nor at a first start while no
    device runs (the engine is retrying its default).
  Only a choice the user made that succeeded is kept; a selection this rule
  makes never is, so a missing device comes back once it is connected again.
  A plain browser tab has no kept choice and sends nothing.
- Inputs and outputs (m5c-ui-io-names; UI redesign 11.1, "Names, pairs and
  levels"): Studio Setup lists the open input's and the output's channels
  with the driver's names (`engine.devices` `inputChannelNames`,
  `outputChannelNames`) and the user's, kept per device in the record's `io`
  ("Process model"); a name changes no document. The main pair is engine
  state that the engine keeps only for the life of its process
  (`mainOutput.wanted`), so after each device open (a new connection, or
  another device in `engine.status`) whose kept pair differs from
  `mainOutput.wanted` the renderer sends that pair once with
  `engine.set_main_output {first}`. A device with no kept pair counts as
  keeping 1/2 (`first` 0): the engine carries `wanted` across
  `engine.select_device`, so without that a pair chosen for one device would
  play the next one's master. Choosing a pair in Studio Setup sends it and
  keeps it for that device only. Levels without arming
  (`engine.input_meters`) have one counted asker in the renderer: Studio
  Setup's input rows, an open input menu and the record-path input card each
  hold it while they show, `{enabled: true}` goes with the first and
  `{enabled: false}` with the last, and it asks again after a reconnect while
  one still holds it. The Inspector's level row reads the armed track's own
  `input:<trackId>` and never asks. The bars are written from one animation
  frame loop over the meter store, never through React.
- The microphone on macOS (m5c-ui-status-first-run): before the renderer opens
  an input on macOS (the deferred input of the first start, or an input chosen
  in Studio Setup) it asks the shell for the microphone permission
  (`window.siann.audio.askMicrophone()`, "Process model", Permissions). A
  refusal (`denied`, `restricted`) opens no input: the output runs alone, a
  toast says so with a Studio Setup button, and Studio Setup's banner carries
  Open System Settings. An input chosen in Studio Setup is kept in the record
  with its output all the same (UI redesign 11.1, decided 2026-12-22): the
  engine opens the output alone this time, and at the start after access is
  granted the kept input opens with it. The deferred input of the first start
  is SIANN's own selection and is never kept. Windows and Linux never ask.
- The device list (m5c-ui-status-first-run): the renderer subscribes to
  `engine.devices_changed` whatever `features.deviceListEvents` says, and then
  reads `engine.devices` and `engine.status` again (Protocol v0 item 39), so
  Studio Setup's lists and the status bar follow a device that comes or goes
  without reopening the window. Where the feature is false (Linux, core-only)
  the list is read at connect, when Studio Setup opens and on Rescan. The
  status bar's device segment is a button that opens Studio Setup and says in
  words what runs or what is wrong (UI redesign 11.1); no engine code is shown
  outside Details.
- Recording (m5b-ui-recording; UI redesign UR-8, 3.1, 3.5): record enable on
  the track header, the strip and the Inspector sends one `record.arm`
  (`R` on the selected track); the armed set and `recording` are read from
  `engine.status` at connect and after a reconnect, from each transport and
  record method's result and from `record.changed`, so a change made by
  another connection shows. The Inspector's monitor button sends one
  `track.set_monitor` (off to input, input or auto to off), and its menu
  (m5c-ui-record-path) chooses off, auto or input; while the selected track
  monitors, the Routing section shows `engine.status` `monitorRoundTripFrames`
  as the monitoring latency in milliseconds. A blocked Record or record enable
  opens a card with the reason and one action (Studio Setup, arming the
  selected track, or the open input's ports, a choice being one
  `track.set_input` and then one `record.arm`). Its input
  selector, the In row of the Routing section, one `track.set_input` over the
  open input's mono ports and stereo pairs; both read the document. Record on
  the transport bar (`Num *`, `Ctrl+Shift+R`) sends `transport.record`; its
  record options panel sends `transport.set_punch` (`I`, `O`),
  `transport.set_preroll` and `transport.set_count_in` and shows what
  `transport.changed` and `engine.status` say. While recording the event
  display's overlay draws a red clip per take from its `startFrame` to the
  playhead with a waveform from the `input:<trackId>` meter frames, outside
  React; the meters of armed tracks read `input:<trackId>`; the committed
  clip `clp_<takeId>` replaces it on `session.changed`, and an early end
  (`endedBy` overflow, disk, device) is a toast. Since m6b-ui-loop-record, with
  `features.loopRecording`: in a loop recording the red clip is the running pass
  (from the left locator in every pass after the one the take began in), and it
  stays while the record state says `committing`; Record and the In selector of a
  track whose take commits are disabled then; the display draws and hit-tests a
  track's unmuted clips over its muted ones; and an overflow after which the track
  went on in a new take is no early end but one toast per track when the recording
  ends, with the length of the gap. The shell holds
  `powerSaveBlocker('prevent-app-suspension')` from the start of a recording
  to its end, the window's close or the engine's loss (`main/power-save.ts`,
  told by the renderer over the preload bridge, `window.siann.power`; a plain
  browser tab holds
  none). Pending takes (`pendingTakes` of the auth reply and `session.sync`)
  are listed in a dialog with Keep (`record.recover_take {accept: true}`) and
  Discard (`accept: false`). Without `features.recording` none of it is in
  the DOM and the boxes stay empty (UI redesign 3.0).
- Export, rename and the file manager (m5c-ui-export; UI redesign 3.6, 11.1):
  three items of the File menu, each only while a project is open (not over the
  start view's scratch bundle). Export Audio Mixdown opens a dialog over
  `render.start {name, start?, frames?}` and `job.status`, polled until the job
  is `done` or `failed`; it exists only while the engine lists both and
  `features.render`, and only with the preload bridge. It commits no revision.
  The protocol has no `job.cancel`, so the dialog waits for the job. Before
  `render.start` is sent it asks the shell whether the file exists
  (`window.siann.exports.exists(name)`: true, false, or null when the shell
  cannot tell, which ends the export with an error), and an existing file is
  asked about. Rename Project sends one `command.execute [session.rename
  {name}]` with `expectedRevision`: a structural command, which the edit guard
  holds while a proposal is heard (UI redesign 4.5 C5); the bundle's folder
  keeps its name. Show in File Manager, and the finished export's button, call
  `window.siann.shell.show({kind: 'project'} | {kind: 'render', name})`, which
  answers whether something was shown (`shell.showItemInFolder`). The renderer
  sends a name, never a path: the shell (`main/exports.ts`) makes
  `<bundle>/renders/<name>.wav` under the bundle it holds as the current one,
  only for a name that matches the engine's rule (`render.start`: 1 to 64 of
  `A-Z a-z 0-9 . _ -`, not `.` or `..`), and shows only what exists, so neither
  entry reaches outside the open bundle. Both handlers check the sender as
  every IPC handler does ("Process model").
- The frontend holds a read model keyed by revision; it never owns session truth.
- Plan review is a first-class UI (m5-plan-review, presented by m5-ui-plan-panel
  as the Plans tab of the right zone; UI redesign spec section 4 and P1-5 give
  the presentation: one card for the selected plan, history rows for the
  others (UI redesign 10.10, P1-13), wording, badges, banner). It lists the engine's plans
  (`plan.list`, `plan.changed`) and for the selected plan shows the steps and the
  diff against the current revision (`plan.preview`; before and after per entity,
  stale entities marked from `plan.status`). Every entity of the preview stays
  reachable on the card: under each step that names it, else under the step
  whose ids its change carries (a cascade, such as the clips, plugin slots and
  sends `track.remove` removes), else in an "Other changes" row (UI redesign
  10.10, P1-13 notes, c). Only the actions valid in the plan's
  state are rendered, with one primary (redesign 4.5 C4; since m5c-ui-plans,
  UI redesign 11.1, "AI plans", the words of the mix-ai review's plans-a):
  - a validated plan offers the A/B switch, "Apply N / M" and "Reject...".
    B is `audition.preview {plan, steps?}` with the ticked steps (absent when
    every step is ticked), never `plan.approve`: the plan stays validated and
    whole; A, or Stop listening, is `audition.hear {side: "main"}`. "Apply N /
    M" (primary, N the ticked steps) is `plan.approve`, with `{steps}` for a
    proper subset, then `plan.apply` of the plan or of the sub-plan whose hash
    that answer names. "Reject..." is `plan.reject` with the note;
  - an applied plan offers "Undo this plan" (`plan.rollback {plan}`);
  - a plan another client left approved offers Apply (`plan.apply`) and
    Reject (`plan.reject`, which the protocol allows on an approved plan); one
    proposed on a branch (approved, with a `proposalBranch`) offers the A/B
    switch (`audition.hear` of main or of the branch), Apply
    (`proposal.merge`, which lands the plan) and Reject (`proposal.discard`;
    `plan.apply` and `plan.reject` are `invalid_state` while it is proposed),
    under the same words.
  The words approve, merge, proposal and main are not shown.
  A chain stops at the first refusal, shows it, retries nothing and leaves the
  plan in the state the engine reports: a refused `plan.apply` leaves it
  approved. A valid action that cannot run now is disabled with the reason as
  its tooltip (redesign 3.0): a stale plan ("needs update") cannot be applied or
  heard; with no step ticked, Apply and B; while a preview is heard the ticks
  are locked. The A/B switch needs an auditioner: while the side heard is
  unknown (no audition port, or not yet read) it is not offered. The UI shows
  which side is heard from the event `audition.changed {heard}` (Protocol v0
  item 25; `{heard: "preview", plan, steps}` for a plan preview), published
  whenever the heard side changes, whoever asked (an agent's MCP `audition`
  too); the renderer never guesses it. The model follows
  `session.changed` and `plan.changed`, never an optimistic plan state. A
  refusal is shown as its code and the catalog's text in every locale, not the
  engine's message (which names entity ids); a `plan_stale` answer names its
  `changedEntities` in user wording (a track by its name, a clip by its track)
  and leaves the plan where it was. The engine's message and the raw refs are
  behind the refusal line's disclosure (P1-5: no entity id is visible without
  opening one). An applied or rolled-back plan is not previewed (its effects are
  already in the head, so a plan that added an entity would answer
  `already_exists`); its history row shows the version (`appliedRevision`), and
  the card shows no hash and no revision: those are behind its closed
  "Technical details".
- The step list is numbered from 1 with every step ticked by default, and Select
  all / Select none (protocol step indexes stay 0-based; only the display is
  1-based). The default applies the whole plan; unticking steps lowers N,
  partial approval of a non-empty proper subset
  (m5-plan-review: "approve, reject and partial approve"; redesign 4.5 C1),
  which the card says before the press: the unticked changes go back to the
  plan's author and this plan closes.
- Reusing open-source web DAW UI code requires a license check first (openDAW is
  AGPL).

## Libraries

License notes are working assumptions; versions and terms are verified and pinned
before adoption, including transitive dependencies.

| Area | Library | License note |
|---|---|---|
| Desktop audio devices, VST3/AU hosting, editors | JUCE 9.0.3 (verified current major on 2026-10-22) | AGPLv3 (ADR-0017) |
| ASIO | Steinberg ASIO SDK, bundled with JUCE 9 | GPLv3 option since October 2025; shipped (ADR-0017) |
| VST3 | Steinberg VST3 SDK (via JUCE) | MIT since VST 3.8 |
| CLAP hosting | CLAP SDK 1.2.10, first adopted in M4 by m4-clap-host | MIT |
| LV2 hosting (headless) | lilv 0.28.0, serd 0.32.10, sord 0.16.22, sratom 0.6.22, zix 0.8.2 and the LV2 1.18.10 headers, pinned to commits by m7-headless-host and built from source as static C libraries (`native/cmake/SiannLv2.cmake`) | ISC (each) |
| ALSA (headless) | alsa-lib, the system's, linked; JACK's libjack opened at run time (`dlopen`), not linked | LGPL-2.1+ (dynamic); LGPL-2.1+ (not linked) |
| Media decoding | dr_libs, libFLAC, libvorbis/libogg | public domain/MIT-0, BSD |
| Resampling (offline and device-side realtime) | r8brain-free-src; libsamplerate as realtime fallback | MIT; BSD-2 |
| Time-stretch | signalsmith-stretch (default); Rubber Band optional | MIT; GPL or commercial |
| Persistent data structures | immer or in-house | BSL-1.0 |
| Lock-free queues | moodycamel ReaderWriterQueue (audio side: `try_*` only, preallocated) | Simplified BSD |
| Realtime logging | rtlog-cpp or in-house ring | MIT |
| Logging (non-realtime) | spdlog | MIT |
| Plan and document hash | picosha2 + in-house JCS + in-house RFC 6962 Merkle | MIT |
| HTTP / WebSocket | IXWebSocket, pinned, behind a thin adapter (first adopted in M3 by m3-protocol-server, v11.4.6 without zlib or TLS; `m7-lan-mode` moves the pin to v13.0.0, still without zlib, with TLS through Mbed TLS for the LAN listener only, ADR-0020; replaced only on a measured gap) | BSD-3 |
| TLS (LAN mode) | Mbed TLS 4.1 LTS, release 4.1.2 with the TF-PSA-Crypto 1.1.2 it ships, the release archive pinned by SHA-256 by `m7-lan-mode` and built from source as static libraries in every build, thread-safe (ADR-0020); also the self-signed certificate and the random bytes of pairing codes and LAN client tokens | Apache-2.0 OR GPL-2.0-or-later; taken under GPL-2.0-or-later (ADR-0020) |
| JSON | nlohmann/json (non-hashed I/O) when the in-house strict parser stops sufficing; not adopted yet. JCS serializer in-house | MIT |
| MCP | in-house thin JSON-RPC | — |
| DAWproject | pugixml + miniz | MIT |
| Build / packages | CMake + vcpkg or CPM | — |
| Tests | Catch2 or GoogleTest; pluginval for hosting tests | BSL-1.0 / BSD; GPL tool, not linked |
| Desktop shell | Electron; packaged by electron-builder 26.18.0 (pinned by m5b-package-windows; NSIS installer, unsigned) | MIT |
| Electron shell tests | Playwright (`@playwright/test`, Electron driver), pinned | Apache-2.0 |
| Frontend language | TypeScript, pinned | Apache-2.0 |
| Frontend framework and bundler | React 19 with react-dom, esbuild, pinned by `m5-read-model` (ADR-0019) | MIT |
| Resizable zones | the app's own: the zones are the mockup's CSS grid (`app/renderer/ui/layout.css`), sized from the layout store, with SIANN's dividers; react-resizable-panels (pinned by `m5-ui-shell`) left with `m5-ui-alignment-chrome`, because its wrappers cannot sit between the grid and its regions | none |
| UI fonts | Inter, JetBrains Mono (`.woff2` in `app/renderer/fonts`, licence texts beside them), pinned releases | OFL-1.1; bundling allowed, the fonts stay under OFL |

Not used: Taskflow (allocates at runtime).

### Licensing decisions (decided 2026-10-22, ADR-0017)

1. JUCE 9 under the AGPLv3, pinned to 9.0.3. Distributed desktop engine builds are
   offered under the AGPLv3 as a whole; SIANN's own code stays GPL-2.0-or-later,
   which may be combined with AGPLv3 code through GPLv3 section 13.
2. AGPL section 13: the protocol exposes the source location and exact commit of
   the running build to every client, and the UI shows it.
3. ASIO ships, using the GPLv3 ASIO SDK bundled with JUCE 9.
4. VST3 through JUCE under the SDK's MIT licence (VST 3.8 and later).
5. Rubber Band stays optional.

## Build, test and CI

- CMake, C++20; MSVC (Windows), Apple Clang (macOS), GCC/Clang (Linux x64 and
  arm64, built natively on an arm64 runner rather than cross-compiled).
- CI matrix: Windows x64, macOS universal, Linux x64, Linux arm64 headless build
  and test.
  The Linux arm64 job ("Native core (ubuntu arm64)", job `native-arm64`,
  m7-arm64-ci) runs on GitHub's hosted arm64 runner `ubuntu-24.04-arm`, free for
  a public repository, with no emulation and no cross toolchain: it configures
  the core-only tree with `-DSIANN_WERROR=ON`, builds it, runs the whole ctest
  suite with `--no-tests=error`, and is selected by the same `native` path
  output as the x64 native job; a pull request that changes `ci.yml` or
  `.github/actions/` takes every job, so the job runs on its own pull request.
  What makes the build headless is its configuration: the job configures
  without `SIANN_WITH_JUCE` and installs no X11 or other desktop package, and
  `test/ci-workflow.test.js` ("the arm64 job is headless: core-only, no JUCE,
  no X11") fails on a workflow that does either. JUCE links statically, so no
  check of the binary's shared libraries could show it. The job also checks
  that the runner is `aarch64` and that the built `siann-engine` is an aarch64
  binary, and, as a secondary check, that `ldd` lists no libX11 or libxcb for
  it. Since m7-headless-host the job also builds the embedded target ("Embedded
  Linux") in a second tree: it installs the headless packages (`libasound2-dev`,
  `liblilv-dev`, `jackd2`) and no desktop package, configures
  `native/build/arm64-headless` with `-DSIANN_WITH_HEADLESS=ON`, builds all of it
  and runs its whole ctest suite with `--no-tests=error`, `siann-host-headless`'s
  tests and `headless_link_test` included (m7-headless-host's second acceptance
  item). `test/ci-workflow.test.js` ("the arm64 job is tracked until the headless
  host builds in it") requires each of those steps for as long as the host is in
  the tree. `CI ok` fails a job its paths selected that did not pass,
  a skip included, so a green `CI ok` on the job's own pull request is a run of it.
  Plus a Linux x64 RealtimeSanitizer job ("Native core RTSan (ubuntu, Clang 20)"):
  Clang 20 from apt.llvm.org, the core built with `-DSIANN_RTSAN=ON`
  (`-fsanitize=realtime` on every target, third-party code included), the whole
  ctest suite with `RTSAN_OPTIONS=halt_on_error=1`, then the `[src]` tests
  explicitly. macOS is not covered: Apple Clang ships no RealtimeSanitizer
  runtime, and the Linux job already runs the same platform-independent core.
  Windows has no RTSan; the allocation guard runs there.
- A core-only build with no JUCE present runs on every CI job.
- `app/` is its own npm package with pinned dependencies (Electron, TypeScript,
  Playwright); the root bridge package stays dependency-free. An `app` CI job on
  windows-latest, macos-latest and ubuntu-latest (under `xvfb-run` with openbox) builds the
  core-only `siann-engine` target, runs `npm ci` and the Playwright Electron tests
  in `app/` with `SIANN_ENGINE_EXE` pointing at the built engine; locally
  `node scripts/check-all.js --app` runs the same after the native step.
- The Node bridge drives the same core-only `siann-engine` (m5b-bridge-native-client):
  a `bridge-engine` CI job on the three OSes (`fail-fast: false`) builds that
  target and runs `npm test` with `SIANN_RUN_ENGINE_TESTS=1` and
  `SIANN_ENGINE_EXE`, so the engine-gated Node tests run too (the CLI plan
  workflow end to end, `--device fake`); `stepsForPath` maps `src/`, `bin/`,
  `test/`, `native/libs/protocol` and `native/apps/engine` to it, and pushes to
  main and the nightly run take it. Locally `node scripts/check-all.js --only
  bridge`.
- The `node` CI job on ubuntu also runs the Node tests with
  `--experimental-test-coverage --test-coverage-include=bin/**
  --test-coverage-branches=70` and fails when the branch coverage of the CLI
  (`bin/siann.js`) falls below 70 % (m5b-bridge-cli-coverage); the flags need
  Node 22.8, so they stay out of `npm test`, whose floor is Node 20.
- `npm run app` at the repository root (`scripts/run-app.js`, Node built-ins only)
  starts the app from a source checkout: `npm ci` in `app/` when its
  dependencies are missing or older than `app/package-lock.json`, `npm run build`,
  the Debug `desktop` preset's `siann-engine` when it is missing (configured and
  built as `scripts/check-all.js` does, through `native/tools/msvc-env.cmd` on
  Windows), then Electron with `SIANN_ENGINE_EXE` pointing at it.
  `npm run app -- --plan` prints the steps and runs nothing.
- The Windows installer ships the `siann-engine.exe` of the `desktop-release`
  preset (Release, JUCE with ASIO, `CMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded`),
  not the Debug `desktop` preset's: a Debug build links the debug CRT
  (`MSVCP140D.dll`, `VCRUNTIME140D.dll`, `ucrtbased.dll`), which Microsoft does
  not license for redistribution, and a dynamically linked Release build needs
  the Visual C++ runtime the user would have to install. The static CRT leaves
  only Windows system DLLs among the engine's imports. It also leaves the engine's
  `_set_abort_behavior` in its own CRT copy, so `main()` clears the abort flags in
  the shared Universal CRT as well ("Process model", Crash); the `desktop-release`
  crash tests (`ctest --preset desktop-release -R crash`) prove a plugin's
  `abort()` still ends the engine with exit code 3 and no dialog.
- A Windows `package` job (pushes to main, workflow_dispatch, and pull requests
  whose paths `stepsForPath` maps to the `package` step: `app/package.json`,
  `app/package-lock.json`, the electron-builder configuration and `app/build/`,
  `app/src/main/`, `native/apps/engine/`, `native/libs/host_*`, `native/cmake/`,
  CMake files, `scripts/run-app.js`, the package tests, and the walkthrough:
  `app/test/e2e/packaged.spec.ts`, `app/test/e2e/cubase-walkthrough.spec.ts`,
  `app/test/e2e/support/walkthrough.ts` and `app/test/e2e/ux-tour.spec.ts`) builds the
  `desktop-release` engine with its crash tests and the NSIS installer with
  electron-builder, runs the package tests, installs silently, repeats the smoke run,
  runs `cubase-walkthrough.spec.ts` against the installed `SIANN.exe` in en, zh-Hant
  and zh-Hans (`m5b-cubase-walkthrough`), runs `ux-tour.spec.ts` once per locale
  against the `desktop-release` engine and uploads the three sets (`tour-package-en`,
  `-zh-Hant`, `-zh-Hans`), uninstalls, and
  uploads the installer with its SHA-256. For the walkthrough and the tour it also
  builds `siann-cli` and `siann_test_plugin_CLAP` of the `desktop-release` preset:
  test tools, not shipped, so the package still holds no executable but `SIANN.exe`
  and `siann-engine.exe`. It reads no secret and signs nothing.
  Locally `node scripts/check-all.js --only package` does the same up to the
  installer, with the walkthrough against `win-unpacked` (the step reports skipped
  off Windows); the steps run in the order node, native, desktop, app, package, gcc.
- The installer carries the licence text of everything third-party it ships, in
  `resources/licenses` (gathered by `app/scripts/collect-licenses.js`): AGPL-3.0
  for the package as a whole (also the installer's licence page) and GPL-2.0 for
  SIANN's own sources; for the engine, JUCE's licence, the ASIO and VST3 SDK
  notices, CLAP, IXWebSocket, r8brain and dr_libs; for the renderer, the OFL
  texts of Inter and JetBrains Mono and the MIT notice of every npm package
  `app/package-lock.json` installs for run time (React, react-dom, its
  scheduler; esbuild bundles them into `app.asar`), as
  `<package>-LICENSE.txt`. Electron's `LICENSE.electron.txt` and
  `LICENSES.chromium.html` sit beside `SIANN.exe`. electron-builder's
  `elevate.exe` is not packed (`nsis.packElevateHelper` false: the per-user
  install has no updater and never elevates), so the package holds no
  executable but `SIANN.exe` and `siann-engine.exe`. The package tests check the
  list, the npm part against the lock file.
- The protocol parity tests run in `npm test` (`test/protocol-parity.test.js`, no
  build: `kMethods`, the MCP tool table and `kNotMcp` read from the C++ sources
  against the protocol docs, the MCP doc's tool table and the app's capabilities
  fixtures) and in ctest (`protocol_parity_test`: `kMethods` is the union of the
  tool methods and `kNotMcp`, disjoint, every exclusion with a reason).
- Long tests are Catch2 tests tagged `[.][long]`: hidden, so the default ctest run
  leaves them out (a ctest guard checks that), and run by the scheduled or
  manually triggered `long-tests` workflow (`siann_cli_tests "[long]"`) on
  ubuntu-latest, windows-latest and macos-latest. M2's 10-minute recording and
  kill test is the first. The same workflow also runs the Node long run (M6b,
  m6b-hour-run) on ubuntu-latest and windows-latest: `scripts/long-record-run.js`
  against `siann-engine`, 16 tracks for 10 minutes at real time on the fake device
  with a random kill seeded by the run, its report uploaded as an artifact. Its
  20-second form is an engine-gated Node test (`test/long-record-engine.test.js`)
  and runs in the bridge job on the three OSes.
- The pull request path lists of `stepsForPath` send `native/libs/playback`,
  `native/libs/graph` and `native/libs/realtime` to the desktop (JUCE) step as
  well as native and gcc: the desktop engine links them, so a JUCE-only
  regression there fails the pull request instead of the next push to main
  (m5b-nightly-quality). These three do not join the package paths: the
  installer's step keeps its own list (`PACKAGE_NATIVE_PATHS`: the host
  libraries, `native/apps/engine` and the build files).
- A nightly workflow, `.github/workflows/nightly.yml` (m5b-nightly-quality),
  runs what is too slow for a pull request. It triggers on a schedule and on
  `workflow_dispatch` only, never on pull requests or pushes, and none of its
  jobs is in `CI ok`, so it cannot block a pull request. It reads no secret
  (`permissions: contents: read`) and uses GitHub's own actions only. Its jobs:
  - `tour`, on windows-latest and ubuntu-latest (xvfb): first the mockup
    fidelity report as the app job runs it on pull requests
    (`mockup-fidelity.spec.ts`, `SIANN_FIDELITY=1`, `--project fidelity`,
    `continue-on-error`, its report uploaded as `fidelity-<os>`, no threshold
    of its own: every gate of `app/test/fidelity/manifest.json` is `report` or
    `pending`); then, on Linux, the CJK fonts (`fonts-noto-cjk`), installed
    after the fidelity run so its measurement matches the app job's; then
    `app/test/e2e/ux-tour.spec.ts` with `SIANN_UX_TOUR=1` once per
    `SIANN_UX_LOCALE` (`en`, `zh-Hant`, `zh-Hans`) against the core-only
    `siann-engine` and `siann-cli`, each locale's PNGs and `index.json` notes
    uploaded as `tour-<os>-<locale>`. A state that fails to render fails the
    job, and `scripts/check-tour-output.js` fails it when a locale has no
    `index.json`, a listed PNG is missing or empty, or the locales captured
    different states.
  - `asan-ubsan`: Clang 20 (apt.llvm.org), the core built with
    `-DSIANN_ASAN_UBSAN=ON` (`-fsanitize=address,undefined
    -fno-sanitize-recover=undefined` on every target, third-party code
    included, as `SIANN_RTSAN` does; Clang only, and not together with
    `SIANN_RTSAN`), the whole ctest suite with `ASAN_OPTIONS` and
    `UBSAN_OPTIONS` carrying `halt_on_error=1`. `ASAN_OPTIONS`,
    `UBSAN_OPTIONS` and `LSAN_OPTIONS` pass the suppression files of
    `native/tools/sanitizer-suppressions/` (`asan.supp`, `ubsan.supp`,
    `lsan.supp`), which hold comments only: a suppression is for third-party
    code and carries its reason on the comment line above it.
  - `fuzz`: `-DSIANN_FUZZ=ON` (Clang only) builds one libFuzzer executable per
    harness function of `native/fuzz/` with
    `-fsanitize=fuzzer,address,undefined`: `siann_fuzz_protocol_frame` (the
    protocol server's handling of one text frame, as the auth frame and on an
    authenticated connection, over the in-memory transport),
    `siann_fuzz_ws_request` (a sequence of JSON requests over the WebSocket),
    `siann_fuzz_meter_frame` and `siann_fuzz_loudness_frame` (the binary frame
    decoders of `realtime_channel.hpp`), `siann_fuzz_mcp_http` (the
    `POST /v0/mcp` body through the adapter), `siann_fuzz_command_json`
    (command and plan JSON parsed and validated), and, from m7-lan-mode,
    `siann_fuzz_lan_static_path` (the LAN listener's served-UI path parser) and
    `siann_fuzz_lan_pair_body` (the `POST /v0/pair` body). Each runs for the same fixed
    `-max_total_time` from its committed corpus, `native/fuzz/corpus/<target>/`
    (generated from the protocol fixtures and the plan fixtures by
    `scripts/generate-fuzz-corpus.js`), and any `crash-*`, `leak-*`,
    `timeout-*` or `oom-*` input is uploaded. The same harness functions run in
    every build as the ctest `fuzz_smoke_test`, so in the native job on three
    OSes and in the RTSan job: every committed seed file, then a bounded count
    of inputs from fixed seeds through a hand-written PRNG (splitmix64), so the
    inputs are the same under MSVC, GCC and Clang.
  - `coverage`: `-DSIANN_COVERAGE=ON` (Clang `-fprofile-instr-generate
    -fcoverage-mapping`), ctest with `LLVM_PROFILE_FILE` per process (`%p`),
    `llvm-profdata merge`, then `llvm-cov show -format=html` and `llvm-cov
    report` with `--ignore-filename-regex` for `_deps` and the tests; the HTML
    is uploaded as `native-coverage` and the summary goes to the job summary.
    Report only, no threshold. The app job of `ci.yml` prints the app's unit
    test coverage (`node --test --experimental-test-coverage`) in its job
    summary the same way.
  - `perf`: `app/test/e2e/perf.spec.ts` with `SIANN_PERF=1`: a generated
    64-track, 2,000-clip session (one plan, synthetic audio in a scratch
    directory) playing on the fake device with meters running; main-thread
    work per frame (median and 99th percentile, from the renderer's
    `performance.measure('siann.frame')` marks around the work of the
    animation-frame callbacks of the event display, the MixConsole meters, the
    track list's meters and the transport display, which exist only under the
    test hook, `window.siannTest`, so production pays nothing), the JS heap
    (`performance.memory`) and cold start from the engine's ready line to the
    first painted session, written to `perf-report.json` against the budgets
    of UI redesign 5.6 and uploaded. Report only at first: it fails on a crash
    or a missing measurement, never on a budget.

Test layers:

| Layer | Contents |
|---|---|
| L0 unit | time, midi, model, command, JCS fixtures shared with Node, DSP |
| L1 determinism | journal replay yields identical document hashes; offline render golden files with tolerance |
| L2 headless end-to-end | CLI builds a session, records from a file-backed fake device, renders, compares |
| Realtime safety | audio-thread allocation hooks, RealtimeSanitizer, ASAN/UBSAN builds (nightly); TSAN not yet |
| Stress | fake device driving callbacks at small buffers; deadline-miss counting; rapid graph swaps; queue overflow; device hot-unplug; disk full; sample-rate mismatch |
| PDC | null tests across direct, send, aux, sidechain; latency change during playback |
| Parity | offline vs realtime null test (through the same SRC when SRC is active); single vs multi-thread bit-identical (when threading exists) |
| Fuzz | protocol input and command JSON: `siann_fuzz_protocol_frame`, `siann_fuzz_ws_request`, `siann_fuzz_meter_frame`, `siann_fuzz_loudness_frame`, `siann_fuzz_mcp_http`, `siann_fuzz_command_json`, `siann_fuzz_lan_static_path`, `siann_fuzz_lan_pair_body` (libFuzzer nightly); the same harnesses as the seeded `fuzz_smoke_test` ctest in every native build. The media decoders (WAV, FLAC) are not fuzzed yet |
| Plugin (L3) | a built-in hostile test plugin (`siann_hostile_plugin`: allocates, throws, changes latency, sleeps, calls back into the host, crashes on a parameter; outcomes under "siann-host: two targets, one interface", Hostile test plugin) plus pluginval-checked real plugins (VST3 and AU at strictness 5; pluginval is JUCE-based and checks no CLAP; `siann_test_plugin` in CI, the compatibility set on maintainer runs) |
| Recovery | kill the engine at random points during recording and editing; verify recovery criteria |
| L4 manual | DAWproject into Cubase / Studio One / Bitwig; recorded per release |

## Embedded Linux

- Engine built with `siann-host-headless`: no JUCE, no X11, no Electron.
- Audio via ALSA or JACK; MIDI via ALSA sequencer.
- Plugins: CLAP and LV2 (headless). No native editors.
- Controlled from a browser on another device (LAN mode rules apply: siann-protocol,
  M7 amendments (m7-lan-mode)).

## What we do not copy from SoundCraft

SoundCraft is a good reference for layering and its command catalog. These parts are
explicitly not a reference for production realtime design:

- Replacing the session `Arc` inside the audio callback and syncing the mixer there
  (`crates/playback/src/lib.rs`), which can free and allocate on the audio thread.
- Decoding whole media files into RAM (`SourcePool`).
- Global PDC that aligns every strip to the slowest one instead of per-edge
  compensation.
- In-process plugins with no isolation plan.

## Documents made stale by this decision

To be updated together with the superseding ADR:

- `docs/adr/0003-start-from-ardour-derived-engine.md` and
  `docs/adr/0014-build-siann-as-headless-daw-runtime.md`: mark superseded; update
  `docs/adr/0000-adr-index.md`.
- `AGENTS.md`: "Engine: implemented in /Users/garyhsieh/siann-engine" and the Ardour
  descriptions; command catalog entries that require the Ardour engine.
- `CLAUDE.md`: "The Ardour-derived audio engine lives in a separate sibling checkout".
- Harness engineering spec: Part 3 (Engine Modification Harness, an Ardour fork
  policy, including 3.2 runtime protocol rules) and 3.5 licensing; section 1.2 gains
  the JCS, number encoding and hash payload rules; section 1.4 and Part 4 point
  `observationHash` at the document hash and keep per-entity plan staleness.
- `docs/superpowers/specs/2026-07-07-siann-headless-engine-runtime-v0.md`: historical.
- `docs/schemas/command-journal-v0.md`: v1 for the native engine (revision DAG,
  WAL, diff-based touched IDs). Done with m5b-bridge-native-client:
  `docs/schemas/command-journal-v1.md` records the bundle, the plan hash, its base
  and applied revisions, the touched IDs (`touchedIds`, the applied revision's
  diff as `plan.apply` returns it) and the document hashes before and after; v0 is
  historical and the bridge refuses it.
- Naming: the existing Ardour checkout directory `siann-engine` collides with the
  new engine name. Rename or archive the checkout (for example
  `siann-engine-ardour-archive`) before new engine code lands.

## Migration from the current repository

- The Ardour engine path is retired.
- The Node bridge remains the shippable product (intake, plans, DAWproject export)
  until M5, and the reference implementation of plan semantics. It moves to JCS
  hashing in M1 so both implementations share fixtures.
- The `siann-intake` skill keeps working against the Node path and later against the
  engine's MCP adapter.
- New code lives in this repository: `native/` (CMake, C++), `app/` (Electron and
  web UI), `fixtures/` (JCS, hash, time and recovery fixtures shared by Node and
  C++). The Node bridge keeps building and testing on its own.

## Milestones

Each milestone has exit criteria and a kill criterion that triggers a design
review instead of pushing on.

| Milestone | Scope | Exit criteria | Kill criterion |
|---|---|---|---|
| M0 Spike | Electron + engine helper process on macOS and Windows; JUCE hosting inside the engine helper process; IXWebSocket server; `siann-host-api` interfaces drafted | Engine starts/stops with the app; renderer connects with token handshake; one third-party VST3 and one AU load, save/restore state, report latency, open editors; signed (Developer ID, hardened runtime) and notarized macOS build runs, built by hand once; focus/Cmd-Tab behavior acceptable | No acceptable editor-window behavior on macOS after 2 weeks: evaluate engine-in-main-process or Tracktion |
| M1 Headless core | time, midi, model, command, revision DAG, journal WAL, checkpoints, session bundle, JCS and Merkle hashing, `siann-host-api`, minimal graph (GraphCompiler, PreparedGraph, ClipPlayerNode, TrackNode with gain, BusNode, SendNode, the sidechain key edge into a node's second input port (no node of its own), MeterNode, FakeLatency), WAV/FLAC decode via dr_libs, offline import conversion, synchronous offline render, CLI | CLI creates a session, imports audio, places clips, sets gain, renders WAV; replay gives identical document hashes; offline PDC null tests pass across direct, send, aux and sidechain paths with static `FakeLatency`; a kill at each commit step (after blob write, after journal append, during checkpoint replace) recovers correctly; Node and C++ pass the same JCS, hash and time fixtures | Structural sharing too slow for 500-track documents: revisit data structure |
| M2 Realtime engine | graph driver, control dispatcher and queues from revision 3 (tested first against a fake audio device), JUCE device, transport, single-threaded graph, structural and parameter channels, outboxes, retire queue, state migration, runtime latency changes, disk streaming, input node, simple recording to disk, device-side SRC | 32 tracks playback without xruns (deadline misses, measured by `siann-cli bench`; disk underruns and SRC underfill also zero) at 256 samples, also with SRC active (44.1 kHz session on a 48 kHz WASAPI shared device); SRC quality and record-offset tests pass; realtime PDC null tests pass, including a latency change during playback; gesture via parameter channel; record 10 minutes and recover after kill; realtime-safety checks clean | Persistent xruns not fixable within the design: Tracktion decision gate |
| M3 Agent access | Protocol server, consistency and security rules, MCP adapter, plans with approval, rollback, audition | An MCP client builds a session through approved plans, rolls back, auditions a branch; reconnect and gap sync tested | — |
| M4 Plugins | CLAP host first (both targets), then JUCE VST3/AU; capabilities; hostile test plugin | Third-party plugins load, save state, compensate latency, survive restart; capability flags exposed to agents | — |
| M5 Desktop UI v1 | Timeline, mixer, plan review UI in Electron | Arrange and mix by hand; review and approve an agent plan visually | — |
| M5b Usable release | Phases 2 and 3 of the UI redesign (as far as its section "Usable release" lists them) with their engine tickets: launch with one command and an unsigned Windows installer; create, open and save sessions; audio import; recording through the protocol with monitoring, punch, pre-roll and count-in; clip fades; markers; master gain, buses and sends; ghosts and audition in place; the Cubase key preset completed. Added on 2026-11-15 so that no part of the UI mockup is unowned (UI redesign 10.5): plan title, intent and actor with connected agents; DSP load and a loudness meter; a read-only time signature display; requests from the user to a connected agent; track notes; the lower-zone editor and the Channel zone | A Cubase user's walkthrough (projects, import, arranging, transport, MixConsole, recording, plan review) passes end to end in English, Traditional Chinese and Simplified Chinese, in CI and against the installed build; the installer runs on a clean Windows machine | The walkthrough cannot be made deterministic on the fake device, or the unsigned installer needs a manual step on a clean machine: review the scope |
| M5c Interface redesign | The designs the maintainer accepted after the UX review of 2026-12-20 (UI redesign spec, section 11), with the engine additions they need: device information and settings, input levels, a test tone, the main output pair, audition of ticked steps. Runs beside M6b | From a connected interface to a recording in three actions, with nothing to set again after a restart; a song exported from the app; every accepted design in the app in three locales | — |
| M6a Automation | Write/Touch/Latch/Trim, lanes, precision contract, and the automation controls of the UI mockup (`m6a-ui-automation`). Since 2026-11-18 also the tools of the mockup that M5b leaves out, with clip mute (`m6a-ui-tools`, `m6a-engine-clip-mute`; UI redesign 10.11) | Automation passes recorded as single revisions; precision documented per format | — |
| M6b Recording production | Loop record with takes in lanes, RF64/BWF, the writer and commit work the one-hour criterion needs, the script that runs it, and MIDI in the engine: instrument tracks, MIDI clips, input and MIDI takes (punch, pre-roll, count-in and the monitoring modes moved to M5b) | One hour 16-track recording criterion passes | — |
| M6c Mixing structure | Groups, VCAs, sidechain, bounce/stems (buses and sends in the document moved to M5b). Since 2026-11-18 also the master as a full channel: mute and plugin slots on the master, with their controls (`m6c-engine-master-channel`, `m6c-ui-master-channel`; UI redesign 10.11) | Production-level criteria list passes | — |
| M7 Embedded | Headless host target on arm64, browser control | Engine runs on a Raspberry Pi class board controlled from a browser | — |

Backlog change (2026-11-14): M5b was added between M5 and M6a for the maintainer's usable-release goal (GitHub #83). It takes from M6b the monitoring modes and punch, pre-roll and count-in, from M6c buses and sends in the document, and adds recording through the protocol, which no milestone owned (only `siann-cli record` records today). The mapping from the goal's criteria A to I to features is in `2026-11-13-siann-ui-redesign.md`, section "Usable release"; the manifest is `.claude/milestones/M5b.json`. M6a is not a prerequisite of M5b.

M5b progress (2026-11-14): m5b-engine-record brings recording to the protocol
(Protocol v0 items 22 and 27, "Recording", "Cycle", `Track.input` in
"siann-model"): device inputs, a track's input, record arm, `transport.record`
committing one revision per recording, input meters, pending takes in
`session.sync` and `record.recover_take`. Items 1 and 2 of the follow-ups' "Before
M6b: recording" are done with it.

Backlog change (2026-12-20, decided by Fable, delegated by the maintainer): M6b's three features became thirteen (`.claude/milestones/M6b.json`). Items 3 to 7 and 9 of the follow-ups' "Before M6b: recording" are features of M6b instead of prerequisites. "Playlists" in M6b means take lanes (`Clip.lane`); track alternatives stay after M6b. MIDI recording needed the MIDI document and graph first, which no milestone owned, so M6b builds them; the maintainer confirmed on 2026-12-20 that MIDI stays in M6b, and that M6b offers choosing a whole take only, without Quick Swipe comping. Two things are still open for the maintainer: the look of the take-lane UI (`m6b-ui-take-lanes`, gate `take-lanes-ui`, which also waits for the UX review of the whole app) and any MIDI UI.

### Status (2026-11-09)

M1 is done (status as of 2026-10-21 below). M2 is exit pending: every feature
is merged (PRs #14, #16 to #18, #20, #21, #24 to #30, #35 and #36), four exit
criteria are met with passing tests in CI (the long recording test included),
and two need the device bench on the maintainer's machine (see "M2 exit check
(2026-11-04)"). M3 is done: every feature is merged (PRs #38 to #43) and both
exit criteria are met with tests that pass in CI (see "M3 exit check
(2026-11-06)"). M4 is exit pending: every feature is merged (PRs #52, #53, #55,
#56, #58 and #60), the plugin tests pass in CI and on the maintainer's machine
with TDR Nova and SlickEQ, and the pluginval runs on the compatibility set (and
its macOS AU half) need the maintainer (see "M4 exit check (2026-11-09)").

M4 interim note (m4-engine-device): `siann-engine` loads its session into a
`PlaybackEngine` and runs the graph driver on a device. `EngineHost`
(`native/apps/engine`) owns the device, the playback engine, an `Auditioner` and the
meter publisher, and serves `protocol::TransportPort` and `protocol::AuditionPort`,
so `command.execute`, `plan.apply`, undo and redo reach the live graph and
`audition.hear` works in the engine process. The main thread is the command and
control thread for now ("Process model"). `session.open` rebinds the host inside
`siann-engine`, `engine.devices` and `engine.select_device` list and choose the
device, the transport and `engine.status` are MCP tools, the bundle is locked while
served, and a session whose media could not load plays once a commit repairs it:
done with m5-engine-sessions-devices (Protocol v0 item 22).

M4 decisions (2026-11-08, Fable, delegated by the maintainer; the wave 2 and 3
plans stopped on them): `render.start` keeps its snapshot and instantiates its
own instances, and `plugin.instantiate` runs inside the request on the command
thread ("Commands and jobs", Jobs v0, plugins); `plugin_slot` and its commands
are fixed ("siann-model"); MIDI output takes the preallocate-and-count option
("Realtime rules and enforcement", condition 3); `pluginEventAny` is drained by
the host's tick and the instance table calls `setBlocksComing` ("Threads and
waiting rules"); the editor flag gives way to `plugin.open_editor` and
`plugin.close_editor`, the capability flags and per-instance status have their
protocol places, and `plugin.set_parameter` is the live, non-journaled path the
plugin crash test needs (Protocol v0 items 14, 18, 19 and 20); the hostile test
plugin's outcomes are written down ("siann-host", Hostile test plugin). Rejected:
the crash trigger in the state blob (item 20) and `render.start` stopping the
transport to move the live graph (an agent's render would interrupt playback and
render the heard side, not head). CLAP editor windows on the desktop target move
to "Before M5" in the follow-ups: M4's exit names no editor, and the UI is their
first consumer.

M5 start (2026-11-09, Fable, delegated by the maintainer): the "Before M5"
follow-ups are M5 features, built first and by the same loop as every feature:
`m5-plugin-registry` (a plugin resolves by `format` and `uid` through a registry of
scanned, approved installs; the document's `path` is a hint among them; `blobPath`
validates its hash), `m5-shell-hardening` (single-instance lock, permission denial,
ready timeout, no devtools or reload, the wedged-quit e2e),
`m5-engine-sessions-devices` (`engine.devices` and `engine.select_device`,
`session.open` and a session lock in `siann-engine`, a graph rebuilt when a commit
repairs missing media, transport and status as MCP tools) and
`m5-clap-editor-window`. The UI features depend on them. M0 is in progress, not
"not started" as its manifest said: `m0-electron-shell` (#47) and
`m0-plugin-hosting` (#48) are merged, and `m0-macos-bundle` waits on the
`apple-signing` gate.

M1 is implemented in `native/` (PRs #3 to #12) and every exit criterion has an
automated test that runs in CI on Windows, macOS and Linux:

| M1 exit criterion | Evidence |
|---|---|
| CLI creates a session, imports audio, places clips, sets gain, renders WAV | `apps/cli` test "M1 exit criterion", run in a non-ASCII bundle path |
| Replay gives identical document hashes | `siann-cli verify` in the same test; `siann-session` reopen tests compare every revision envelope |
| Offline PDC null tests across direct, send, aux and sidechain paths | `siann-graph` tests; three paths cancel to exact zero, nested buses within 1e-6 |
| A kill at each commit step recovers | `siann-session` tests: media written but not journaled, torn journal tail, corrupted record, interrupted and tampered checkpoint |
| Node and C++ pass the same JCS, hash and time fixtures | `fixtures/` checked by `test/jcs.test.js`, `test/merkle.test.js`, `test/fixture-parity.test.js` and the native suites |
| Kill criterion: structural sharing too slow for 500-track documents | Not triggered: 500 tracks and 5,000 clips with 100 edits take 0.16 s (MSVC Release) |

Known limits carried into later milestones: the PDC tests build graphs
directly, because the M1 document has no buses or sends yet; the history is a
single chain (proposal branches arrive with audition in M3); overlapping clips
sum. Revision 3 (realtime data flow) is still required before M2.

M2 interim (playback engine): the playback assembly (session document to
streaming graph plus the entity-to-slot map for the control dispatcher) lives
in `siann-playback`, above `siann-engine` and `siann-realtime`. FLAC media plays
through an in-memory `MediaReader` (decoded once when the graph is compiled)
until a streaming FLAC reader exists; WAV media streams from disk.
Gestures on a track fader (gain, pan, mute) commit at `gesture.end` as one
plain `track.set_gain`, `track.set_pan` or `track.set_mute` revision carrying
only the end value. The start value is not recorded in the command: the
overlay never changes the document mid-gesture, so the start value is the
value in the parent revision. A plain gesture commit stays that way; a write
pass (M6a, m6a-write-passes) records both as its first and last points
("Automation", Write modes, item 8). The protocol's `gesture.end` (Protocol v0 item 24, M5) reports the start
value in its result and keeps this plain commit; other parameters are rejected
before a gesture opens, so every open gesture can be ended.
Duck-and-swap for a structural edit ducks the whole master output in M2, not
only the affected paths ("Publishing and retiring graphs"): a structural
compile builds a new graph from the document and does not yet report which
streams and instances it reused, so every structural recompile (a track added,
removed or changed in anything but gain, pan and mute) dips the full mix for
one fade length (5 ms) down and back up. Ducking only the affected paths
follows when buses and plugins make the recompile paths distinct (latency
recompiles already ramp only their affected edges; see the next note).

M2 interim (realtime PDC): a runtime latency change is answered by the graph
driver itself, in its control-side `poll()`, with
`PreparedGraph::recompile()`. Until the instance table exists (plugins, M4),
state migration is done by the recompiled graph sharing the previous graph's
node instances and every compensation delay line whose length is unchanged
(shared ownership, released on the control side when the last graph using
them retires); only the delay lines whose compensation changed are rebuilt.
The disk streams the shared instances read stay alive with them: the driver
reports a graph as retired to the playback engine only when the last graph
recompiled from it is retired.
The swap ramps only the affected edges (rebuilt delay lines and edges leaving
the node whose latency changed), holds them at zero until the rebuilt lines
are full, then raises them; unaffected paths are untouched. A recompile that
arrives while a rise is still running (start-up, after a locate, or the hold
and rise of an earlier recompile) ducks the whole output instead, and the
affected edges, plus those an earlier hold still covers, are held after the
swap all the same. A recompile keeps every slot, so parameter changes for the
original epoch still apply. A recompile that fails (a path above the
compensation limit) leaves the live graph playing with its old compensation
and is flagged through `latencyFault()` on the graph driver and the playback
engine (node, new latency, error code) until a later recompile succeeds; the
protocol event that reports it to clients and agents arrives with M3.
Structural edits (other publishes) and locates still duck the whole output.

M2 exit check (2026-11-04), on `main` at 9c6c00c. `node scripts/check-all.js
--gcc --desktop` passes (Node tests, dev preset 307 ctest tests, desktop preset
319 ctest tests, g++ -Werror syntax check), and CI on that commit is green
(run 41753381539, every job including "Native core RTSan (ubuntu, Clang 20)"):

| M2 exit criterion | Status | Evidence |
|---|---|---|
| 32 tracks for 60 s at 256 samples, zero xruns, default device (`m2-exit-xruns`) | Needs the maintainer | Not run by the harness: the default device is the maintainer's studio monitors, and the bench session sums 32 in-phase 440 Hz sines at 0.1 each (peak 3.2, clipped at full scale). Run `siann-cli bench <dir> --tracks 32 --buffer 256 --seconds 60` from the desktop preset (Release recommended) with the monitors muted or on a silent output, and record the JSON here. On the paced fake device the same run reports 11,250 callbacks, 0 xruns, 0 underruns, 0 SRC underruns and a 3.9 ms maximum callback against a 5.3 ms period (Debug build); this does not replace the device run. |
| Same bench with SRC active (44.1 kHz session, 48 kHz device); SRC quality and record-offset tests (`m2-exit-src`) | Tests met; device run needs the maintainer | The `[src]` tests in `siann-realtime` (sine, aliasing and impulse through output and input SRC, block-size independence, resampling state), the playback parity test through SRC and "Loopback null test through input and output SRC" pass. The bench with `--rate 44100` on the 48 kHz WASAPI shared default device is owed, with the same caution as above. On the fake device (which runs at the session rate, so no SRC) the 44.1 kHz run reports 0 xruns. |
| Realtime PDC null tests, including a latency change during playback (`m2-exit-pdc`) | Met | `ctest -R pdc`: 22 tests pass, including the four realtime null tests through the graph driver, the four "latency change during playback is recompiled and nulls again" tests and the offline/realtime parity test. |
| A fader gesture through the parameter channel commits one revision (`m2-exit-gesture`) | Met | `siann-playback` test "A fader gesture moves the sound through the parameter channel and ending it commits exactly one revision", plus the pan and mute gesture tests. |
| Record 10 minutes and recover after a kill (`m2-exit-record`) | Met | `siann_cli_tests "[long]"` (hidden from the default ctest run, guarded by `siann_cli_long_tests_hidden` and `siann_cli_long_tests_listed`): "A 10-minute take records every frame of the counter and commits" records 600 s of device time on the fake device at 4x with the counter input and checks 28,800,000 frames, zero overflows and every sample on one consecutive counter; "A 10-minute take killed at 9 minutes recovers every flushed block" kills the child once its ready file reports 540 s durable and recovers at least those frames, content checked the same way. Both pass on Windows (dev preset, Debug): 154 s and 139 s. They run nightly and on `workflow_dispatch` in `.github/workflows/long-tests.yml` (Linux and Windows); its first run, dispatched on `main` at 9c6c00c (run 41755387142, 2026-11-04), passed on ubuntu-latest and windows-latest. The CLI kill test "A recording siann-cli killed mid-take leaves a pending take that recovers" now waits on `--ready-file` instead of polling the WAV header and the manifest the child rewrites (a reader could make the child's atomic replace fail on Windows) and passed 20 consecutive runs (`ctest -R "killed mid-take" --repeat until-fail:20`). |
| Realtime-safety checks clean: allocation guard on every realtime test, RTSan where Clang is available (`m2-exit-rt-safety`) | Met | Every realtime test binary links `siann_rt_alloc_guard` (rt, realtime, playback, host_fake, host_desktop, cli). The CI job "Native core RTSan (ubuntu, Clang 20)" (`m2-rtsan-ci`) builds the core with Clang 20 from apt.llvm.org, `-DSIANN_RTSAN=ON` and `-DSIANN_WERROR=ON`, runs the whole ctest suite with `RTSAN_OPTIONS=halt_on_error=1` (the dev preset's tests plus the four `siann_rtsan_canary_*` tests, which expect allocation, lock and sleep inside the realtime scope to be reported and nothing under the disabler), then `siann_realtime_tests "[src]"` explicitly. Its commands, run as written in WSL with Clang 20.1.8 before the pull request: build clean, 300 ctest tests passed, `[src]` passed, no RTSan report outside the canaries (see "Device-side SRC (M2)"). The job reruns on every pull request and on `main`; it passed on `main` at 9c6c00c (run 41753381539). |

Kill criterion (persistent xruns): not triggered so far; it can only be judged
after the device bench runs.

M3 can start in parallel with M2 because M2's meter test page already needs the
protocol.

M0 interim (plugin hosting, m0-plugin-hosting): `JucePluginHost` in
`siann-host-desktop` implements `PluginHost` for VST3, and AU on macOS (ADR-0018, Amendment 2); LV2 stays
off until a milestone needs it. What the audio thread may call stays on
`PluginInstance`: `process` and the any-thread reads of capabilities, latency and
tail. In M0 `process` discarded its `EventList`: the plugin got an empty MIDI
input (until m6b-midi-graph), and MIDI it produces is dropped with the block (the M4
plugin node decides how MIDI output is carried). The tail and the latency are values kept by the
instance: the formats allow the call behind the tail on the UI thread only (VST3
`getTailSamples`), and JUCE's latency is a plain int written on the message
thread, so the main thread reads both at load, after `setState` and when the
plugin reports a change, into atomics, and neither the reader nor the audio
thread enters the plugin. Everything else lives on `PluginControl`,
reached through
`PluginInstance::control()`, as "siann-host-api" requires of control-only
operations: `getState`, `setState`, and, all message-shaped, `parameters`,
`getParameter`, `setParameter` (normalized values), `openEditor` (with an
`EditorOwner` holding the native window), `closeEditor`, `editorOpen`,
`editorNativeHandle` and `setEventSink`, whose `PluginEvent` values (latency
changed, parameter edited, restart requested) are plain data for
`pluginEventAny`; `PluginHost` gained `scanPath` for one bundle. `getState` wraps
the plugin's blob in an envelope (magic, version, plugin uid, size), so `setState`
refuses another plugin's blob with parameters unchanged; a plugin that refuses
its own payload cannot be seen through VST3 or AU and keeps its parameters. `setState`
during playback holds the plugin out of processing until it returns: JUCE's VST3
wrapper reads pending parameter values into a block and hands them to the plugin
inside `process`, so a value set just before a restore could otherwise land after
it and silently win. `process` never waits for this. It skips the plugin and passes
its input through, as it does between the halves of a `kIoChanged` restart; the main
thread waits for the block in flight, and a restore during playback costs that dry
stretch. Accepted for M0 (2026-11-07): a restore is a user or agent action (load,
undo, an audition switch), its dry stretch is the plugin's `setStateInformation`
plus at most one block, and no production path calls `setState` during playback
yet. `setState` is never a parameter path: a value change goes through
`setParameter`. Audition (A/B of proposals) is the case that will make restores
during playback frequent; its design records that each switch of a plugin's state
is one such stretch. A fade around the gap belongs with worker processes. A
descriptor's `uid` leaves out the install path, so state follows a plugin to
another machine; `instantiate` keeps the two apart, loading the bundle at the
descriptor's `path` and nothing else, so two installs of one plugin never stand in
for each other. A stale path fails; a descriptor without a path needs exactly one
known install. `scan` lists format, path and name without running plugin code,
because a bundle that crashes on load would take the engine with it (one on the
maintainer's machine does, now and then); `scanPath` loads and probes a single
bundle in the process until plugin workers exist, and the rest of a descriptor
comes from it.
`MainThreadLoop` makes the main thread JUCE's message thread and dispatches until
a predicate holds, which needs `JUCE_MODAL_LOOPS_PERMITTED=1`. Windows owns editors
through `GWLP_HWNDPARENT`; on macOS they float and the engine switches from
accessory to regular while one is open. The hosting tests load
`siann_test_plugin`, a delay of known length built by the desktop preset, so
latency is checked against audio, and the plugins named by `SIANN_TEST_VST3` and
`SIANN_TEST_AU` on the maintainer's machines. The same checks (state round trip,
runtime latency change measured in audio, editor) run against the plugin's VST3 and,
on macOS, its AU. The maintainer plugins prove state, an editor they must have, and
reported latency against the delay of an impulse; the runtime latency change is
proven on `siann_test_plugin` only, because TDR Nova has none to drive: every value
tried on all 75 of its parameters left it at 184 frames at 48 kHz, its Quality
modes included. The engine's `main()` runs `MainThreadLoop` in a `SIANN_WITH_JUCE`
build, and `--owner-window` carries the Electron window handle; since M4 the
plugin comes through `plugin.instantiate` and `plugin.open_editor` (see "Process
model"); a launch test checks the owner across
processes and an Electron test checks it is the real window. The macOS and Linux
halves count only once the desktop CI matrix is green on the pull request: they
cannot be built on the Windows machine this was written on.

M3 interim (proposal audition, m3-audition): proposal branches live in
`siann-command`'s `History` (`branch`, `commitOn`, `merge`, `discard`,
`reachable`, plus `commitOnParent` and `mergeReplay` for replay) and are
journaled by `siann-session`, whose branch commit records carry `branch`.
`Session::proposePlan` applies an approved plan onto a new branch at its base
revision, the entry point for m3-mcp; the plan-to-branch link lives in
`PlanStore` (`proposalBranch`, `proposedPlan`), `Session::merge` guards the
plan's read and write sets through `History::merge`'s guarded entities and
marks the plan applied at the merge revision, and `Session::discard` drops the
link. Audition is an `Auditioner` in `siann-playback` over the playback engine:
it hands the heard side's document to `PlaybackEngine::update`, points gesture
commits at the heard branch (`setGestureBranch`), merges and discards through
`Auditioner::merge` and `Auditioner::discard`, and checks
`PlaybackEngine::estimateCost` against `PlaybackOptions::auditionBudget` first.
M2's whole-output duck applies to an A/B switch as to any structural edit. The
budget is the stand-in described under "Proposal audition (A/B)". The protocol
methods for proposals arrive with m3-mcp.

M3 exit check (2026-11-06), on `main` at 04c8f6c. CI on that commit is green
(run 42105732783, every job: Node bridge, native core on Windows, macOS and
Linux, the JUCE desktop host on all three, and RTSan); the native core runs
467 ctest tests on each platform. `node scripts/check-all.js --gcc` on the
exit branch passes (Node tests, dev preset build and ctest, g++ -Werror syntax
check).

| M3 exit criterion | Status | Evidence |
|---|---|---|
| An MCP client builds a session through approved plans, rolls back and auditions a branch (`m3-exit-e2e`) | Met | `siann_protocol_tests` "an MCP client builds a session through approved plans, rolls back and auditions a branch" (`[protocol][mcp][e2e]`) passes in CI on Windows, macOS and Linux. Over real HTTP (IXWebSocket, 127.0.0.1) with the MCP bearer token (a request without it is 401) it submits, approves and applies a plan that adds a track and a clip, submits and approves a second plan, proposes it onto branch `p1`, auditions `p1`, merges it (`branch-merge`), rolls the merged plan back (`rollback`, document hash back to the pre-merge hash), renders and polls the job, saves, and opens another bundle. The MCP scope rules (propose by default, `approve_plan` and `execute` scope_denied there) are covered by the `[protocol][mcp]` adapter tests. |
| Reconnect and gap sync are tested (`m3-exit-sync`) | Met | `siann_protocol_tests` `[protocol][sync]` and `[protocol][events]`, all passing in CI on the three platforms: "a client that detects a gap syncs and continues" (an outbox of two on a congested socket drops three events; the next event reveals the gap, the client calls `session.sync`, its read model matches the head document hash and the following event applies without another sync), "a reconnecting client resyncs" (two commits while disconnected; the hello reports seq, revision and document hash, the client syncs once, and a reconnect that missed nothing does not sync), "large sessions sync in chunks at one revision", "an overflowing outbox drops events and leaves a visible gap", and "a duplicate requestId returns the original response, also after a reconnect". |

Seen during the check, outside M3: the scheduled "Long tests" run on `main`
(run 42014565325, 2026-11-05) failed on windows-latest in "A 10-minute take
killed at 9 minutes recovers every flushed block" (`content.mismatchAt` was
22,782,208, a sample off the counter, after recovery); ubuntu-latest passed.
It belongs to `m2-exit-record` and is a follow-up for M2.

M4 exit check (2026-11-09), on `main` at bd7daf2. CI on that commit is green
(run 42574475057, every job: Node bridge, native core on Windows, macOS and
Linux with 640 ctest tests each, the JUCE desktop host on all three with 693,
695 and 690, the Electron shell on all three, and RTSan with 644), and its
desktop jobs pass pluginval v1.0.4 at strictness 5 on `siann_test_plugin.vst3`
(Linux and macOS) and its AU (macOS). `node scripts/check-all.js --gcc
--desktop` on the exit branch passes on the maintainer's Windows machine with
`SIANN_TEST_VST3` set to TDR Nova (Node tests, dev and desktop presets built and
tested, g++ -Werror syntax check).

| M4 exit criterion | Status | Evidence |
|---|---|---|
| Third-party plugins load, save state, compensate latency and survive restart; capability flags are exposed to agents (`m4-exit-plugins`) | Plugin tests met; pluginval on the chosen plugins needs the maintainer | Load, state and latency: "plugin host: the maintainer's VST3 loads, keeps its state, reports latency and opens its editor" (`[juce][plugin][thirdparty]`) passes on Windows with TDR Nova (87 assertions: state round trip of every parameter, reported latency equal to the measured delay of an impulse, editor) and with TDR VOS SlickEQ (34 assertions); in CI "plugin host: Apple AUPeakLimiter loads in CI" runs the same third-party check on macOS. The hosting contract is covered on `siann_test_plugin` (VST3, AU, CLAP) by the `[juce][plugin]` and `[clap][plugin]` tests (state blobs, runtime latency changes, restarts during playback). Compensation in the graph: "PDC null test: a latency-reporting plugin on one track still lines up with the other" (`[engine][plugin][pdc]`), "plugin table: a restart to a new latency recompiles and PDC still lines up" and "PluginNode reports the instance's latency and its changes". Restart: "a plugin crash during playback ends the engine, and the relaunch recovers the session" and "a crash asked for while stopped lands at the first block played, and the relaunch recovers" (`[engine][launch][crash]`, the hostile plugin's crash parameter; `session.sync` returns the pre-crash revision and document hash, and playback advances), the Playwright e2e "a plugin crash during playback restarts the engine and the renderer reconnects to the recovered session" (`app/test/e2e/crash.spec.ts`, Electron shell job in CI), and "plugin table: a state blob loads, and a missing one loads the default state". Capability flags: "engine.capabilities lists the plugin methods, formats and flags", "engine.status carries plugins[] with nulls for a missing plugin" (`[protocol][plugin]`) and "the desktop engine lists its JUCE formats and a VST3's capability flags" (`[engine][launch][juce]`). Owed by the maintainer: `SIANN_PLUGINVAL=<pluginval v1.0.4> node scripts/pluginval.js --compat` (no pluginval on this machine; Surge XT, VST3 and CLAP, is not installed yet), with Superior Drummer 3, UAD 1176 and HALion Sonic when authorised, and on the macOS machine `SIANN_TEST_AU` and the AU half of `--compat` with TDR Nova and Surge XT. The third-party restart is proven on the built-in plugins only: a crash relaunch with a third-party plugin in the session is part of the same maintainer run if wanted. |

Later runs (2026-11-10, on the Mac through `siann-macos`, main a4b8f96): the
third-party restart case "a third-party plugin beside a crashing one comes back
running with its parameter and latency" (`[engine][launch][crash][thirdparty]`, PR
#66) passes with TDR Nova VST3 here (139 assertions) and on the Mac (133), so the
restart is proven with a third-party plugin. `SIANN_TEST_AU` with TDR Nova AU passes
on the Mac (87 assertions: format `au`, measured delay 184 equal to the reported
latency, state round trip, editor opened and closed), run in the logged-in Aqua
session. `node scripts/pluginval.js --compat` with pluginval v1.0.4 at strictness 5
(2026-11-11, main 37352ef): on Windows TDR Nova, TDR VOS SlickEQ, Surge XT
(VST3), Superior Drummer 3 and UAD 1176 (`uaudio_ua_1176.vst3`, authorised by the
maintainer) all PASS, HALion Sonic SKIP; on the Mac, in the Aqua session, TDR Nova
VST3 and AU PASS (two non-fatal AU warnings: current program -1, disabling
non-main buses failed), the rest SKIP. Still owed: the Mac's Surge XT entries
(VST3 and AU), once the maintainer installs Surge XT there.

Seen during the check, outside the exit criterion: two `main` runs went red
after a merge and green on the next commit, neither in M4 code paths. Run
42472787360 (PR #56) failed fetching JUCE (HTTP 504 from GitHub); run
42532033151 (PR #58) failed on macos-latest in "On a paced device with a butler
thread, play, locate and stop run clean" (one of 637, M2's paced-device test),
which passed on every later run. The latter is a flake to watch as an M2
follow-up.

M5c exit check (2026-12-30), on `main` at 9104b4f. All 22 features are merged
(#200, #201, #210, #212, #213, #215, #217, #218, #220, #221, #223, #232, #235,
#237). The evidence is CI on `main`: pull request runs cover Windows and Linux,
and the daily scheduled CI run adds macOS. The scheduled runs of 2026-12-25,
2026-12-27 (52181999754) and 2026-12-29 (52429900128) are red on "Electron shell
(macos-latest)" and on nothing else. The milestone is `exit_pending`.

| M5c exit criterion | Status | Evidence |
|---|---|---|
| With an interface connected, a recording needs at most three actions in a new project, and nothing has to be set again after a restart (`m5c-exit-recording`) | Not met: macOS red; the hands-on run needs the maintainer | `record-path.spec.ts` "a: from a first start with an interface, T, Enter, R and Record record; after a restart nothing has to be set again" and cases b to i pass on Windows and Linux (scheduled run 52429900128, 449 passed and 3 skipped on each). On macOS, case a fails in runs 52181999754 and the one of 2026-12-25 (`expect(received).toBeNull()`, received `"none"`). The same runs also fail `studio-setup.spec.ts` (the kept input after a restart; rate and buffer; the Windows case), and `i18n-fit.spec.ts`, which checks that the record path's cards fit. In run 52429900128 the macOS job stopped earlier, in seven app unit tests: the info line's hint, the toolbar's tooltips, the snap hint, the plugin picker's panel, a list's footer and the start view's form. The info line's test expects `Ctrl` where macOS shows `⌘`. No macOS e2e ran in that run. Owed by the maintainer: gate `interface-hands-on` (the studio interface on ASIO: choose it, record, unplug it, restart SIANN; which output pair the speakers are on), and gate `macos-microphone` on a Mac. |
| A song is exported to a WAV file from the app (`m5c-exit-export`) | Met (main a033e35, CI 52429900128) | `export.spec.ts` "(a) to (c) the whole project, then between the locators: the WAV is as long as its range, the file is shown, no revision is made" and cases d to h (an existing name, a refused name, a failed render, Rename Project, input-method keys) pass on Windows and Linux in run 52429900128 and on all three systems in run 52181999754, where macOS passed them too. |
| Every design in the table of UI redesign 11.1 is in the app in the three locales, except take lanes (`m5c-exit-designs`) | CI part met; the reading needs the maintainer | `cubase-walkthrough.spec.ts` B to G passes in en, zh-Hant and zh-Hans on Windows and Linux (run 52429900128) and on macOS (run 52181999754). The nightly tour in the three locales, with the fidelity report, is green (Nightly quality 52474612797, main f186288). Owed by the maintainer: gate `wave-screenshots` (the tour per locale beside the accepted mockups) and gate `zh-terms-m5c` (預備拍, 預捲, 插入錄音, 定位點, 匯流排, 分次軌, AI 助手). |

Before the milestone can be `done`, three things are needed. First, fix the
macOS failures above: the app unit tests that assume Windows, and the record
path, Studio Setup and fit e2e cases, each of which checks a restart or the
record path's cards. Second, a scheduled CI run (or `gh workflow run ci.yml`)
must go green on macOS. Third, the maintainer must answer the four human gates.

M6c exit check (2026-12-30), on `main` at 4437a98. All five features are merged:
m6c-groups-vca and m6c-engine-master-channel (#228), m6c-sidechain (#229),
m6c-bounce (#230) and m6c-ui-master-channel (#239). The evidence is CI on `main`:
push run 52590395429 (95931fd, every engine feature merged) is green on Windows
and Linux, and the scheduled run 52429900128 (a033e35, every engine feature
merged) is green on "Native core (macos-latest)" and "Desktop host with JUCE
(macos-latest)"; its one red job, "Electron shell (macos-latest)", is M5c's (see
"M5c exit check"). Push run 52601863511 (9104b4f, #239 merged, no native change)
is green except two cases outside M6c's code paths, each once: on "Native core
(windows-latest)", "arming needs an input that covers the track's, and follows the
document" (`engine_record_test.cpp`, `no_device` where `no_input` was expected,
then "the audio device stopped"; 2152 of 2153 passed), and on "Electron shell
(windows-latest)", `lan.spec.ts` "pairing, the connected shell, a reload, a
revoke, pairing again and a read_only second context" (473 passed). Both are
flakes to watch (M5b recording and M7 LAN). The exit criterion has five parts, one
per line of "Production-level criteria". Three are met by tests; two need runs the
maintainer owes. The milestone is `exit_pending`.

| M6c exit criterion (`m6c-exit-production`) | Status | Evidence |
|---|---|---|
| 64 tracks at 48 kHz and 128 samples, 30 minutes of playback, zero xruns, disk underruns and SRC underfill on a reference machine per platform | Needs the maintainer | Gate `reference-machines` is open: no reference machine is named for any platform, and no run is recorded. The run is `siann-cli bench <bundle> --tracks 64 --buffer 128 --seconds 1800` on each named machine, with the JSON kept (`xruns`, `underruns` and `srcUnderruns` all `"0"`, `bufferFrames` 128, `deviceRate` 48000), recorded per release. The nightly "Performance scenario (ubuntu)" (`app/test/e2e/perf.spec.ts`, a generated 64-track session; Nightly quality 52474612797, f186288) is green, but it measures the UI and reports only; it is not this run. |
| PDC error of 0 samples across direct, send, aux and sidechain paths (null tests) | Met | Graph: "PDC null test: direct path against a delayed path", "... a send to an aux bus with its own latency", "... nested aux buses at different depths", "... a sidechain input lines up with the main input" (`graph_test.cpp`). Offline from the document: "PDC null: a latent track insert and a send to a bus with a latent insert", "PDC null: a three-level bus chain with a latent insert on each level nulls against a direct copy" (`offline_test.cpp`); "PDC null test: a sidechain from the document lines up with the main input", "... a sidechain still nulls with the latent insert on the key's track", "... a bus as the sidechain source", "... a keyed slot on a bus and on the master", "PDC null test: a latent plugin on the master equals the same plugin on a bus every track feeds" (`plugin_graph_test.cpp`). Realtime: "plugin table: PDC nulls in realtime across a send and a three-level bus chain with latent inserts", "plugin table: a latent master insert is reported and lines up in realtime with the plugin-free render" (`plugin_instances_test.cpp`), "A sidechain in the realtime graph lines up with the main input and nulls", "plugin.set_sidechain during playback recompiles and the output nulls after the swap" and the four "A realtime sidechain nulls ..." cases (`sidechain_playback_test.cpp`). Over the engine process: "a keyed CLAP slot rendered by render.start nulls against its key" (`engine_launch_test.cpp`). The key at the plugin's port: "clap host: a key equal to the main input nulls the sidechain layout after its latency", "plugin host: the key reaches a VST3's sidechain bus by port". |
| One hour of 16-track recording with a forced kill loses at most the last second and no edit before the last journal fsync | CI part met; the hour needs the maintainer | The 10-minute run of the same script, 16 tracks on the fake device with a kill at a seeded random time (`scripts/long-record-run.js --tracks 16 --seconds 600`), is green on Windows and Linux (Long tests 52505561414, f186288, which holds every M6c engine feature). The hour on a real interface is M6b's exit (`m6b-exit-hour`, gate `long-run`; runbook, "The M6b one-hour run") and is not recorded yet. |
| A plugin crash during playback: the UI survives, the engine restarts, the session recovers | Met | "a plugin crash during playback ends the engine, and the relaunch recovers the session", "a crash asked for while stopped lands at the first block played, and the relaunch recovers" (`engine_launch_test.cpp`, ctest on all three systems); with a third-party plugin, "a third-party plugin beside a crashing one comes back running with its parameter and latency" (see "M4 exit check (2026-11-09)", later runs). |
| Offline render equals realtime render (null test) for the same session | Met | "The mix of a bounce equals the manual device's realtime output after the fade-in" and "Stems line up under a latent insert and, without master processing, sum to the mix" (`bounce_test.cpp`); "Realtime at master -6 dB is sample-identical to renderOffline of the same document after the fade-in", "Realtime with buses and sends is sample-identical to renderOffline ...", "Realtime with a VCA is sample-identical to renderOffline ..." (`playback_test.cpp`); "Realtime with automation lanes is sample-identical to renderOffline after the fade-in"; "render.start writes renders/<name>.wav equal to the offline render, job.status walks to done" (`jobs_test.cpp`). The protocol's tables, docs and fixture agree: `protocol_parity_test` (ctest) and `test/protocol-parity.test.js` (`npm test`) pass in the runs above. |

Before the milestone can be `done`, the maintainer names the reference machine
per platform (gate `reference-machines`) and the 64-track bench passes on each,
and the one-hour recording run of M6b passes (gate `long-run`). M2's owed device
benches do not block this exit (M6b, prerequisites).

M7 exit check (2026-12-30), on `main` at ea481f7. All three features are merged:
m7-arm64-ci (#231), m7-headless-host (#233) and m7-lan-mode (the spec #234, the
feature #236 and its hardening #238). The evidence is CI on `main`: push run
52590395429 (95931fd, every M7 feature merged) is green, including "Native core
(ubuntu arm64)", which builds and tests the core on an aarch64 runner, checks
that its `siann-engine` is an aarch64 binary linking no X11, xcb or JUCE library,
and then configures, builds and tests the headless host (`SIANN_WITH_HEADLESS`)
in a second tree on the same runner, and "Headless host (ubuntu-24.04)", the same
headless suite on x64. The two LAN fuzz targets, `lan_static_path` and
`lan_pair_body`, run seeded in `fuzz_smoke_test` (ctest, the native jobs of that
run); no nightly libFuzzer run holds them yet (the last, Nightly quality
52474612797 at f186288, predates #236), so the next scheduled one is the first.
One LAN case was red once since: on "Electron shell
(windows-latest)" of push run 52601863511 (9104b4f), `lan.spec.ts` "pairing, the
connected shell, a reload, a revoke, pairing again and a read_only second
context" (see "M6c exit check"); a flake to watch. The feature acceptance items
are met by tests; the one exit criterion is the maintainer's board (human gate
`board`), so the milestone is `exit_pending`.

| M7 feature acceptance | Status | Evidence |
|---|---|---|
| No JUCE and no X11 in the headless build; ALSA device implements AudioDevice with the stop contract; LV2 through lilv implements PluginHost (`m7-headless-host`) | Met | `headless_link_test` (no X11, xcb, Wayland, GTK or JUCE library in `siann-engine`'s or the tests' dependencies, no `juce::` symbol); "The ALSA device's stop() returns only after a slow callback has finished", "On ALSA's null PCM the device keeps the stop contract", "A PCM that goes away stops the ALSA device and reports it lost, after the last callback", "The ALSA device's audio path allocates nothing" (`alsa_audio_device_test.cpp`, `alsa_pcm_integration_test.cpp`); JACK: "On a dummy JACK server the device keeps the stop contract, and what it plays comes back"; LV2: "The LV2 test plugin keeps acceptance item 2: latency reported and heard, state, no editor", "Parameter events land on the LV2 block that carries them", "The LV2 audio path allocates nothing, with the main thread setting values beside it" (`lv2_plugin_host_test.cpp`); engine: `engine_plugins_test` (formats `["clap","lv2"]`) and `engine_headless_device_test`. On x64 and aarch64 in CI. |
| A Linux arm64 headless build and test job (`m7-arm64-ci`) | Met | "Native core (ubuntu arm64)" (`.github/workflows/ci.yml`, job `native-arm64`, a native arm64 runner): the core's ctest, the aarch64 and no-graphical-library check of `siann-engine`, and the headless host's ctest in its own tree; held by `test/ci-workflow.test.js`. Green in push run 52590395429. |
| Explicit opt-in; the engine serves the UI over https so the self-signed certificate is accepted once, or pairing installs a local CA; read-only, operate and approve scopes (`m7-lan-mode`) | Met in CI; a real browser on a real network at the board | Opt-in: "without --lan each client method is not_supported" (`lan_methods_test.cpp`). TLS and the served UI: "the certificate is ECDSA P-256 with the SANs, valid 397 days", "a second start reuses the certificate" (`lan_certificate_test.cpp`), "GET / is index.html and each listed extension has its content type", "every LAN response carries the security headers" (`lan_static_test.cpp`). Pairing: "the outstanding code pairs once, with the scope it was made with", "a code is pairing_failed 300 seconds after it was made" (`lan_pairing_test.cpp`); "a paired token authenticates the command socket, /v1/realtime and GET /v0/peaks", "a revoked token is invalid_token and its open sockets close" (`lan_clients_test.cpp`). Scopes: "read_only, operate and approve each allow exactly the methods of their rows" (`lan_scopes_test.cpp`). In Chromium against the real engine: `lan.spec.ts` (pairing, wss, a reload, a revoke and a read_only second context; the pairing screen's fit in three locales and on a phone). The certificate exception in a real browser (Safari among them) is the test matrix's manual row (3.2), owned by the maintainer at the board. |

| M7 exit criterion | Status | Evidence |
|---|---|---|
| The engine runs on a Raspberry Pi class board controlled from a browser (`m7-exit-board`) | Needs the maintainer | Gate `board` is open: no board is set up and no run is recorded. CI covers the build and the tests on aarch64 and LAN mode in a browser on loopback, not a board, an audio interface or a second device on a LAN. The check: on the board (64-bit Linux, an audio interface), build the headless tree (`cmake -S native -B native/build/headless -DSIANN_WITH_HEADLESS=ON`, with `libasound2-dev`, `liblilv-dev` and, for JACK, `jackd2`) and run its ctest; build the LAN bundle on any machine (`cd app && npm run build`, giving `app/dist/lan`) and copy it over; start `siann-engine` with `--lan --lan-state <dir outside the bundle> --lan-port 443 --ui-dir <dist/lan>` and the interface's ALSA or JACK device; from a browser on another device on the LAN (Safari among those tried), open the origin from the ready line, compare the certificate's fingerprint with the ready line's before accepting it once, pair with the bootstrap code, and play, record and approve a plan; pair a second `read_only` client and see that it cannot edit. Record the board, the interface, the browsers and the result here. |

Before the milestone can be `done`, the maintainer sets up the board (gate
`board`) and the run above passes on it.

| M6a exit criterion | Status | Evidence |
|---|---|---|
| Automation passes are recorded as single revisions; precision is documented per format (`m6a-exit`) | Met (main a6df29d, 2026-12-20) | One `automation.write_pass` revision per pass, in `write_pass_test.cpp` of the playback library: Touch ("A Touch pass on a track pan commits one write_pass under the derived id and gesture.end commits nothing"), Write ("A Write pass on a bus gain captures from arming to transport stop, gesture or not"), Latch ("A Latch pass on a send level holds its last value until transport stop"), Trim ("A Trim pass with Touch writes the old lane plus the gesture's difference"); over a cycle each pass is its own revision ("A locate and a cycle wrap end the pass; each cycle pass is its own revision"). Over the real engine process: "a Touch pass over the protocol commits one write_pass, journaled once, undone and replayed". Precision: built-in targets by m6a-lanes' render and playback tests; CLAP, "clap host: a parameter event's value is heard from its own sample"; VST3, "plugin host: a parameter event reaches a VST3 at its block's first sample" and "a VST3 lane rendered by render.start lands block-accurately"; AU (macOS), "plugin host: a parameter event reaches an AU at its block's first sample". The table users and agents read is in `docs/schemas/protocol-plugins-v0.md`, "Automation precision", held to the engine's constant by `test/precision-docs.test.js`. |

Known limits, outside the criterion: plugin parameters take lanes but no write
passes; the UI creates no lane on a send or a plugin parameter; W is not saved
with the project.

## Risks

1. Scope: a production DAW is multi-year work. Mitigation: measurable criteria,
   kill criteria, the Node product shipping meanwhile.
2. Plugin compatibility and stability. Mitigation: JUCE hosting on desktop, hostile
   test plugin, crash recovery, a message-shaped host interface ready for sandboxing.
3. Realtime correctness. Mitigation: the realtime data flow rules, enforcement in
   debug and CI, stress tests.
4. macOS packaging and plugin windows. Mitigation: helper app design validated in M0.
5. Licensing (JUCE, ASIO, VST3, AGPL network clause). Mitigation: decisions before M2.
6. Reference drift: SoundCraft moves fast; it is a reference, not a dependency.
7. Protocol latency for gestures. Mitigation: parameter channel and optimistic UI for
   continuous gestures only.

## Revision 3 changes

The review of revision 2 found six gaps in the realtime data flow. Revision 3
resolves them in the sections named here:

1. Graph ownership without a callback: "Graph ownership" (graph driver states).
2. Command-thread duties and deadlock risk: "Threads and waiting rules" and the
   control dispatcher in "Two channels into the audio thread".
3. Queue completeness: "Queues", now including MIDI, disk rings, butler requests,
   seeks and two plugin event queues.
4. Locate without underruns: "Locate".
5. Instance lifetime: "Publishing and retiring graphs" (one transition in flight,
   duck-and-swap, identity-based retirement).
6. Gestures, audition and recording offset: "Gestures", "Proposal audition" and
   "Latency model".

Revision 3.1 changes after an independent review: two ring slots per track
("Locate"); pinned instance lifetimes ("Publishing and retiring graphs"); newer
epochs wait at the queue head ("Two channels into the audio thread");
non-blocking messages, device control on the main thread, and the render and MIDI
threads in the table ("Threads and waiting rules"); the watchdog, the pending-graph
rule and offline parameters ("Graph ownership"); the write-pass end marker
("Write modes"); the calibrated, monitored-path recording offset and a fixed SRC
FIFO fill ("Latency model", "Device-side SRC").

## Open questions

1. When to introduce plugin worker processes. They end the hosted-plugin lock
   exception under "Realtime rules and enforcement" (ADR-0018). Proposed trigger
   (2026-11-07, open to the maintainer): the first of (a) a hosted-plugin crash or
   a restart-attributed xrun reproduced on a maintainer machine, (b) hosting a
   plugin set the maintainer did not choose, (c) the first build distributed
   beyond the maintainer's machines.
2. Developer ID certificate and notarization key: the maintainer's Apple Developer
   account exists; the certificate and key are created at the end of M0 (ADR-0017).

## References

- SoundCraft: https://github.com/storytold/soundcraft (architecture reference)
- Research brief: `D:\research\2026-09-19-ai-driven-daw-open-source-33u7\BRIEF.md`
- Reviews: `D:\research\siann-arch-review\`
- RFC 8785, JSON Canonicalization Scheme
- [Harness engineering spec](2026-07-11-siann-harness-engineering-spec.md)
- [ADR index](../../adr/0000-adr-index.md)

# Milestone follow-ups

Findings from reviews that did not block a merge. A milestone's `prerequisites`
point here; its first run takes the listed section into its features.

## Before M5: a session must not choose what code loads (from PR #55)

Taken into `m5-plugin-registry` (decided by Fable, delegated by the maintainer,
2026-11-09): the "Before M5" sections are M5's wave 1 and 2 features, built by the
workflow's TDD, verify and land loop before the UI features that depend on them,
rather than fixed by hand before the run. Each section below names its feature.

Found by the automated security review of `m4-plugin-node`. Neither is reachable
while the engine opens only the maintainer's own sessions; both must be fixed before
a session from anyone else can be opened (import, a shared bundle, the M5 UI's open).

- `PluginInstanceTable` loads `slot.path` from the document as given
  (`native/libs/playback/src/plugin_instances.cpp`, `descriptorOf`), so a session
  names a library and opening it runs that library. The spec calls the path an
  install hint. Resolve the plugin by `format` and `uid` through a registry of
  scanned, user-approved installs, use the path only to choose between known
  installs, and refuse a path outside it, a UNC path and a path inside the bundle.
- `blobPath` joins the `stateBlob` text to `<bundle>/blobs` without checking it is
  64 hex digits, so `sha256:../../x` reads a file outside the bundle as plugin
  state. Validate the id where the document is parsed and in `blobPath`.

Taken: `m5-plugin-registry` (Protocol v0 item 21) fixes both. Every load resolves
`{format, uid}` through `host::PluginRegistry` (installs keyed by `{format, path}`,
filled from `scan` and `--plugin-dir`, approved through `plugin.approve` and kept in
`--plugin-registry`); a slot's path is only a hint between approved installs, and a
UNC path, a path inside the bundle or an unregistered one is never opened.
`blobPath` throws `bad_state` for anything but `sha256:` and 64 lowercase hex digits.

What it leaves:

- A library holding several plugins (a VST3 shell, a CLAP file with more than one
  descriptor) is one install. Since fix/m5-plugin-registry-followups it is approved
  as the plugin `plugin.approve`'s `uid` names (no uid is `invalid_params`), not as
  the first its probe lists; but only one plugin of it is approved at a time, and
  the others stay unresolvable until installs are keyed by `{format, path, uid}`
  once probed.
- Closed by fix/m5-plugin-registry-followups: `SIANN_ENGINE_TEST_ARGS` takes a JSON
  array of strings, so the e2e tests pass a `--plugin-dir` with a space in it.

## Before M5: the shell (from PR #47)

Taken into `m5-shell-hardening` (decided by Fable, delegated by the maintainer,
2026-11-09), except the session lock, which lives in the engine (the trust boundary,
where `session.open` is made to work) and is `m5-engine-sessions-devices`'.

- Two app instances can share one session: there is no `requestSingleInstanceLock`
  and no session lock. Fix before any UI can write to a session.
- No ready timeout: a launch that neither writes a ready line nor exits waits
  forever (`supervisor.ts`).
- A kill failure leaves a live child counted as gone: `failLaunch` never ends its
  stdin, and a failed SIGTERM never tries SIGKILL.
- `main.ts` has no permission handler: `getUserMedia` and notifications are granted
  in the renderer.
- The default menu exposes `toggledevtools` and reload. Check the packaged build.
- Untested: ready during stop, start twice, stderr trim, ready-line strictness, CRLF,
  and the window-open and navigation guards.
- `supervisor-process.test.ts`: stop the supervisor in `finally`, as a give-up
  regression still hangs the runner.
- The bounded quit wait on a wedged engine has unit and process tests but no e2e.

## Before M5: CLAP editor windows on the desktop target (gui extension embedding into a window siann-host-desktop supplies)

Done (2026-11-10) in `m5-clap-editor-window`: `host::EditorWindowFactory` in
siann-host-api, `JuceEditorWindowFactory` in siann-host-desktop, and the engine's
desktop build hands it to `ClapPluginHost` (spec, "siann-host: two targets, one
interface"; Protocol v0 item 19). The headless target supplies no factory and keeps
`editor_failed`.

Taken into `m5-clap-editor-window`, wave 2 after `m5-plugin-registry` so its tests
name the plugin the registry's way (decided by Fable, delegated by the maintainer,
2026-11-09).

Moved from "Before M4 wave 2". Decided by Fable, delegated by the maintainer,
2026-11-08: `plugin.open_editor` lands in `m4-plugin-node` and answers
`editor_failed` for a CLAP plugin on the desktop target until this window exists
(Protocol v0 item 19). M4's exit names no editor, and the M5 UI is the first to
open one by a click, so the window is M5's.

`ClapPluginHost` reports the gui extension in `capabilities().editor` and
`hasEditor`, and `openEditor` throws `editor_failed`: siann-host-clap has no window
to embed into, and the core must not gain one. The editor protocol method
(`m4-plugin-node`, last item) needs siann-host-desktop to supply a top-level window
and hand its native handle to the host, which then runs the gui extension's
create, set_parent and show on the main thread. Editors in the headless target stay
out, as the spec says.

## Before M5: the M4 exit's third-party restart (from PR #62)

The M4 exit check (2026-11-09) proved the restart only with the built-in plugins.
Decided by Fable, delegated by the maintainer, 2026-11-09: M4 stays
`exit_pending` with the maintainer's pluginval runs owed (runbook, "Human gates by
milestone"), and M5 starts. Not an M5 feature and not an M5 prerequisite (2026-11-09):
it is a test of M4's exit, not of the UI. An agent closes the restart gap in one small PR beside
M5's first feature: a `[engine][launch][crash][thirdparty]` case in
`engine_launch_test.cpp` puts the `SIANN_TEST_VST3` plugin in slot A with one
parameter set and the hostile plugin in slot B, crashes the engine through
`plugin.set_parameter`, relaunches, and checks slot A is `running` with its
parameter and latency restored. It SKIPs naming the variable when unset. Run it here
with TDR Nova, and on the Mac through `siann-macos`.

Windows half done (2026-11-09): the case is in `engine_launch_test.cpp` ("a
third-party plugin beside a crashing one comes back running with its parameter and
latency"). The moved parameter goes into slot A's state blob, written before the
instantiate, because a live `plugin.set_parameter` is not durable (Protocol v0 item
20) and a crash drops it; no method reads a parameter back yet, so the test checks
the value through the blob (a fresh instance in the test process reads it back) and
the relaunch's unchanged document hash. On this machine with `SIANN_TEST_VST3` set to
`C:\Program Files\Common Files\VST3\TDR Nova.vst3` it passes, 139 assertions: Nova's
"Band 1 selected" moved to 0, latency 184 frames before the crash and after the
relaunch, slot A `running` before and after playing again.

Mac half done (2026-11-10, through `siann-macos`, main a4b8f96): the same case with
`SIANN_TEST_VST3=/Library/Audio/Plug-Ins/VST3/TDR Nova.vst3` passes, 133
assertions, with the same parameter and 184 frames before and after the relaunch.

## Before the M5 exit: plan review's minor findings (from PR #77)

For the ux-review gate (the maintainer decides):
- The default approval granularity (whole plan by default, step checkboxes for
  partial approval) was chosen by the implementer; the manifest names the
  operations, not the default. The spec records it as decided; the maintainer
  confirms or changes it, and the spec then says so (it marks the choice
  provisional, pending the M5 ux-review).

## Before M4 wave 2: the graph driver says when blocks are coming (from m4-clap-host)

Taken into `m4-plugin-node` (decided by Fable, delegated by the maintainer,
2026-11-08): its acceptance names the three calls below, and the spec's "Threads
and waiting rules" M4 interim note records them.

`PluginInstance::setBlocksComing` exists so a CLAP `getState` or params flush waits
for the next block instead of pausing while the driver runs. Nothing calls it yet:
`m4-plugin-node` (PluginNode in a GraphDriver callback) calls it with true when the
driver's callback source starts and false after it stops, for each instance it
holds, and for an instance inserted while it runs. Until then `ClapPluginHost` falls
back to its guess from the last block (spec, "siann-host: two targets, one
interface").

## Before M5: the engine's device (from m4-engine-device)

Taken into `m5-engine-sessions-devices`, with the session lock from "the shell"
above (decided by Fable, delegated by the maintainer, 2026-11-09). Closed by that
feature: `engine.devices` and `engine.select_device`, the six MCP tools,
`session.open` rebinding the host, the media retry and the bundle lock (Protocol v0
item 22, docs/schemas/protocol-engine-v0.md).

- A protocol method to list and select devices, so a UI choice needs no restart.
- MCP tools for `transport.*` and `engine.status`: they are protocol methods only.
- `session.open` is `not_supported` in `siann-engine`: rebind the `EngineHost` (its
  playback engine and auditioner) inside `ServerOptions::openSession`.
- A session whose media cannot be loaded stays silent until a relaunch, even after a
  commit repairs it: let `EngineHost` load again then.

## Before M4: plugin hosting (from PR #48)

Decided by Fable, delegated by the maintainer, 2026-11-07. Taken into M4's features:
the engine running a device (new `m4-engine-device`, with ADR-0018 condition 4),
condition 1's test, per-instance timing, the no-lock check and the >31-channel guard.

Closed:

- Bench's `TimedDevice`: it already wraps `rt::CallbackTimer`, and the engine reports
  from the driver's own timer, so there is no second consumer.
- An X server with no window manager kills an opened editor with BadAtom. That is a
  CI artifact, not a product target, and CI runs openbox.
Deferred:

- MSVC's localized `/showIncludes` is not parsed, so a changed commit header does not
  rebuild `about.cpp` locally. `VSLANG=1033` had no effect on this machine's compiler.
  Workaround: delete `about.cpp.obj`. CI is not affected.
  Fixed for sccache builds on 2026-12-20: one cause was sccache replaying another build
  directory's header paths; each build directory now has its own entries
  (`native/cmake/SiannCompilerCache.cmake`).

- `startInBackground` registers every engine launch with LaunchServices about 110 ms
  after spawn. Measure engine ready time with and without it on `siann-macos`; it
  becomes a feature only if the cost is over 100 ms.

## Before M6a: fader gestures (from m5-mixer)

1. `gesture.update` reaches the control dispatcher through the command inbox and
   the command thread (Protocol v0 item 24). If fader latency through that path is
   noticed, hand `param.set` from the protocol thread straight to `controlInbox`,
   keeping the lease checks on the command thread.
2. Multi-touch gestures: the renderer's `ReadModel` holds one gesture overlay and
   the `GestureController` one gesture, so two faders cannot move at once (the
   server's lease table already keys by target).
3. Closed without a change (decided by Fable, delegated by the maintainer,
   2026-12-05): a plain gesture commit keeps the end value only, the start
   value being the parent revision's; a write pass records both as its first
   and last points (spec, "Automation", Write modes, item 8).
4. Done by `m5b-engine-monitoring` (M5b): a live graph with a monitoring node runs
   while the transport is stopped, so a monitored track's meter reads its input
   (`engine_record_test`); a graph without one still meters nothing while stopped,
   and an armed track's `input:<trackId>` entry meters either way. The mixer's
   meters e2e test still plays the transport.
5. A realtime socket the engine closes on its own while the command socket stays
   open is reopened at the session client's next state change, not at once.

## Later: plans in the UI (from m5-plan-review)

1. `plan.list` and `plan.preview` are protocol methods only: there are no
   `list_plans` or `preview_plan` MCP tools in v0 (an agent knows the plans it
   submitted and reads them with `plan_status`).
2. Plans stay in engine memory and are not persisted in the bundle (spec,
   "Plans"); a relaunch or `session.open` empties the review list.
3. Done by `m5c-ui-plans` (UI redesign 11.1 and 4.5 C5): the preview is named from the event's `plan` and `steps`, and while it is heard the edit guard blocks what it blocks for a branch, a fader gesture committing onto main with the preview following it.
   Before it: for `m5c-ui-plans` (from m5c-engine-audition-ticked): the app reads
   `heard: "preview"` as a proposal branch. `PlanStore`'s `audition.changed`
   handler stores it as the heard side (`app/src/renderer/model/plan-store.ts`),
   `structuralBlocked` (`model/edit-guard.ts`) then disables structural edits,
   and `HearingSwitch.tsx` shows it as an unnamed proposal. This is deliberate
   until `m5c-ui-plans` adds the Audition button and the banner. That feature
   names the preview from the event's `plan` and `steps`, and decides which
   edits stay blocked while it is heard (the engine commits them onto main, and
   the preview follows).

## Before M6b: recording (from PR #46)

Items 1 and 2 are done by `m5b-engine-record` (M5b, 2026-11-14), where recording reaches the protocol: `endedBy` is `stop`, `overflow`, `disk` or `device` (the names the protocol uses; `--seconds` and an interrupt are both `stop`), in the CLI result, the take manifest and `record.changed`. Since 2026-12-20 the rest are features of M6b, not prerequisites: 3 is `m6b-overflow-continue`; 4, 5 and 6 are `m6b-writer-stall`; 7 is `m6b-commit-off-thread`; 9 is `m6b-ui-loop-record`. Item 8 stays with M5b's `audio-hardware` and `macos-run` gates.

1. Make an early end unmissable: add `endedBy: "seconds" | "overflow" | "interrupt"`
   next to `overflows` in the `record` result.
2. Record `overflows` and `endedBy` in the take manifest as an optional field, and
   surface it as a protocol event when recording reaches the protocol.
3. Closed by `m6b-overflow-continue`. After an overflow, start a new take at the next
   block, so the rest of the performance is captured with a known gap:
   `engine_record_test` "an overflow ends the take and the recording goes on in a new
   take" and the `[overflow]` cases after it, `monitoring_test` "auto monitoring keeps
   passing the input across an overflow and the restart of the take",
   `record_methods_test` "record.changed lists both takes of a track after an
   overflow", `engine_launch_test` "a kill while a continuation take records leaves
   both takes pending".
4. Closed by `m6b-writer-stall`. Add an end-to-end CLI overflow test with a test-only
   `--ring-frames`, and cover the `--fake-speed` ring scaling: `cli_realtime_test`
   "record ends the take on an overflow, reports it and commits a contiguous take"
   and "record scales the default ring with --fake-speed up to the cap".
5. Closed by `m6b-writer-stall`. Put `overflows` in the ready file, so the kill tests
   say "overflowed" instead of failing at `REQUIRE(child.running())`: `cli_kill_test`
   "The kill tests' wait names an overflow that ended the recording".
6. Closed by `m6b-writer-stall`. Stop the writer thread stalling: the ready file is
   written without a flush (`durable_file_test` `[replace]`), the flush runs on a
   thread of its own (`recording_test` "drain keeps appending and rewriting the
   header while a flush is held"), and the ring holds 5 s at every session rate
   (`capture_ring_test`).
7. Closed by `m6b-commit-off-thread`. Commit off the command thread: `commitTakes`
   hashed every take file, read whole, on the command thread when a recording
   stopped. Each take is now hashed streamed on a worker, and a later tick commits:
   `takes_test` "The streamed hash equals sha256 of the bytes and holds one buffer",
   `engine_record_test` "while the commit is held the host answers and edits commit;
   released, the takes are one revision", `record_methods_test`
   "record.recover_take accept is a job that holds no request up". `siann-cli` does
   the same on its one thread.
8. macOS input permission: no entitlement (`com.apple.security.device.audio-input`)
   or `NSMicrophoneUsageDescription` is tracked in the repository, so opening an
   input on a real Mac will need them once m0-macos-bundle lands. CI uses the fake
   device only; this belongs to the audio-hardware and macos-run gates.
9. Closed by `m6b-ui-loop-record`. The app's error catalog
   (`app/src/renderer/i18n/errors.ts`) had no entry for `nothing_armed` or
   `track_recording`: the codes of "Recording" in protocol-engine-v0.md are in en,
   zh-Hant and zh-Hans, and `test/record-error-codes.test.js` fails for a code
   the doc names without one.
10. From `m6b-loop-takes`, no owner yet: a loop recording's commit places one clip per
   pass on the command thread, and each command copies the clip table, so the time
   grows with the square of the clips. Measured on 2026-12-20 in a release build, one
   take: 300 passes 12 ms, 1,200 passes 96 ms, 2,400 passes 333 ms, 4,800 passes
   1.3 s. Placing a take's clips in one step would make it linear. Audio is not held
   up.
11. From `m6b-ui-loop-record`, no owner yet: `engine.status` carries no `committing`,
   so a window that connects while a recording commits learns it from the next
   `record.changed` only. Until then Record looks enabled, and the engine refuses
   it as `invalid_state`, which the app shows as a toast. The same holds after a
   `session.sync` (a gap, another session) during a commit: the app drops
   `committing` then, since the `record.changed` that ends it may be one the sync
   covers.

## Later: from the plan phase of M5b (2026-11-18)

Decided by Fable, delegated by the maintainer, 2026-11-18 (UI redesign spec, 10.11).
None of these blocks M5b; each has no owner yet unless it names one.

1. A plugin editor closed from its title bar is not reported: `editorOpen` exists
   only in the results of `plugin.open_editor` and `plugin.close_editor`. A slot's
   `e` follows the last result. An `editor.changed` event, or `editorOpen` in
   `engine.status` `plugins[]`, would let it follow the window.
2. Closed. `m6a-write-passes` added the `pan` gesture target on `bus:<id>` and
   `m6a-ui-automation` uses it where `features.automationWritePasses` is listed: a
   bus's pan sounds while it is dragged, as a track's.
3. "Narrow" and the menu beside the rack switches of the mockup (`mixer-racks`)
   are not rendered: the strip width of UI redesign 2.3 is stored in
   `siann.layout.v1` but no narrow strip layout exists, and the menu has no
   content defined. Whoever defines them names the owner.
4. `session.inspect` returns branch ids without their head revisions, so a renderer
   that reconnects while a proposal is open shows dashed ghosts until the next
   `proposal.changed` (UI redesign 4.3).
5. The saved mark of `m5b-ui-project` is the renderer's and does not survive a
   relaunch: a session reopened with journaled, unsaved revisions starts unmarked.
   A checkpoint revision in `session.sync` would let it.
6. `plan-step-2-title` stays masked in the fidelity run until a clip has a name of
   its own (the clip half of E-4, which no milestone owns).
7. Crossfades (the rest of E-9 after `m5b-engine-clip-fades` and
   `m6a-engine-clip-mute`), Shuffle, slip, zoom history, the stationary cursor,
   context menus and the key-command editor stay in phase 3 of the UI redesign
   without a milestone.
8. Closed by `m5c-ui-channel-inspector`. The left zone's Editor tab (the second span
   of `inspector-tabs`, Cubase's editor Inspector) had no owner and no content
   defined; the Inspector's foot that held its box is removed (6A; UI redesign 11.1).
9. The plugin picker of `m5b-ui-inserts-master` cannot choose among the plugins of
   one library (a VST3 shell, a CLAP with several descriptors): `plugin.approve`
   without a `uid` answers `invalid_params` naming them, and the picker shows that
   refusal. A list of the uids to pick from would let such a library be approved.
10. A strip's insert rack holds two slots and scrolls inside its row beyond that. A
    rack that grows with the chain needs `lower-zone.css` and `tokens.css`, which
    are the maintainer's.
11. A session opened by another client (a trusted MCP agent's `create_session`,
    or `session.open` from a second protocol client) is unknown to the shell's
    recent list and to its restart path, which relaunches the bundle the renderer
    last reported (`m5b-ui-project`): `session.opened` carries no path. A `path`
    in `session.opened` (or in `session.sync`) would let the renderer report it.
12. A remembered bundle that another program holds at launch (`session_locked`)
    ends, after the restarts, in the supervisor's "keeps stopping" dialog instead
    of the start view (`m5b-ui-project`). The shell could read the engine's last
    stderr line and fall back to the scratch bundle with the start view.
13. Closed by `m5c-ui-record-path`. The monitor button of `m5b-ui-recording`
    toggled between `off` and `input`; `auto` (monitor while stopped on an armed
    track and while recording), which the engine has, was shown when a plan or
    another connection set it but had no way to be chosen in the UI (UI redesign
    3.5; 10.11, 16). The button now has a menu with off, auto and always input
    (UI redesign 11.1, "From plugged in to recording").
14. Monitor is in the Inspector only, the one place the mockup draws it (10.11,
    16). A monitor button on the track header and the strip needs a fourth
    `.msr` in `strip()`'s button row, which does not fit an 88 px strip, so
    `tokens.css`, `lower-zone.css` and the mockup would change: the maintainer's.
15. Punch, pre-roll and count-in are in the Record button's options panel
    (10.11, 17). Toggles in the transport bar itself need a mockup and a token
    change: the maintainer's.
16. The bus and send steps other than add and remove (`bus.set_gain`, `bus.set_pan`,
    `bus.set_mute`, `bus.set_solo`, `bus.rename`, `bus.set_output`, `send.set_level`,
    `send.set_pre`, `send.set_enabled`, `track.set_output`) get no ghost in M5b
    (`m5b-ui-sends-buses`; UI redesign 4.2, 10.11, 25): they are read on the plan card.
    A ghost cap on a bus fader, a ring on a send's switches and a dashed output
    selector would draw them in place.

## After m6a-write-passes (decided by Fable, delegated by the maintainer, 2026-12-05)

1. Return time: a Touch pass released while playing jumps to the old curve at
   the frame after its end (spec, "Automation", Write modes, item 9). Cubase
   ramps back over a return time.
2. R and W for a send in the UI. The engine arms `send:<id>` `level`;
   `m6a-ui-automation` puts R and W on channels only (track, bus, master).
3. Write passes on plugin parameters, once m6a-precision has the
   `plugin_slot:<id>` lane target and plugin gestures commit a command.
4. Mute as a lane target (a stepped lane), which Cubase automates.
5. Keeping the arm state in the session file, if users ask for W to survive a
   reopen; it stays out of the document either way.

## After m6a-ui-automation (decided by Fable, delegated by the maintainer)

1. A fader, a knob or a send's level does not move with a reading lane: it shows the
   static value, or the pass's while a write pass is open on it.
2. Automation lanes of buses and of the master have no row in the event display,
   because they have no track header. R and W are on their strips.
3. A plan's lane steps (`automation.add_lane`, `automation.set_points`,
   `automation.set_read`, `automation.write_pass`) get no ghost: they are read on the
   plan card.
4. A lane on a send or a plugin slot is shown and edited once it exists, but the UI has
   no way to create one (a parameter list per slot is the generic plugin parameter
   work, UI redesign 3.5). Its header shows the parameter's id (`Comp: 7`) until then.
5. Cubase's Draw tool also draws a clip's volume curve. Here key 8 edits automation
   points only; the clip curve has no milestone yet.

## After m6b-ui-take-lanes (decided in its spec check)

No owner yet for any of these.

1. Done (take audition, 2026-12-27): the take lanes' listen button (the arrange
   mockup's `takes-a` draws a speaker on each lane header) plays its take through
   `audition.take`, which changes no document, revision or plan (UI redesign 3.5 (f);
   architecture spec, Protocol v0 item 47).
2. MIDI take lanes: a loop recording on an instrument track gives MIDI clips with a
   lane, and the app draws no MIDI clip yet, so they get no take lane, no choice and
   no Keep or Takes to tracks.
3. Editing inside a take lane: a clip in a take lane can be selected and chosen, but
   not moved, trimmed, split or faded there; those gestures stay on the track's own
   row. Swipe comping (11B of the UX review) is not planned yet.
4. Takes to tracks does not copy the track's settings: no engine command duplicates a
   track with its inserts, sends, input and level, so the new tracks start at the
   defaults of `track.add`. Duplicate Track's command list (`m5c-ui-add-track`) could
   be reused for the mix settings, input and sends; plugins still cannot be copied.
5. The take lanes show a pass's length, not the clock time of the recording, which
   the document does not hold (UI redesign 3.5). An engine field would be needed.

## After m5c-ui-sends (decided in its spec check)

For `m5c-ui-mixconsole`, which owns the MixConsole's geometry:

1. Closed by `m5c-ui-mixconsole` (UI redesign 11.1, "MixConsole strips"): the
   rack box is `--strip-rack-h` (40 px) and a slot `--insert-slot-h` (16 px),
   the slot's text is 11 px (`--fs-small`) in a strip's rack, the dividers
   between the tracks, the buses and the master are drawn, and the master stays
   at the right while the strips scroll.
2. The send's fill keeps `--bg-5` on the slot; the mockup draws a translucent
   blue with a line at its end, which would need a new token.
3. The bus strip keeps the track strip's background; the mockup's darker bus
   strip would need a new token or a shared rule. Only the name tag is ported
   (`.strip.bus .nametag`).

## After interface wave 5 (m5c-ui-mixconsole, m5c-ui-start-projects)

Left by the review at landing, 2026-12-24:

1. The fader at the default lower zone: with two racks lit at 280 px the fader
   is about 60 px and the scale shows five labels, where the accepted design
   promised 140 px (UI redesign 11.1, "Heights"). A taller default is a change
   to `--lower-zone-h`, the maintainer's.
2. The MixConsole draws no scrollbar and the master is pinned, so nothing but a
   strip cut under the master's shadow says that more strips or Add Bus lie to
   the right. A scroll cue needs a look the mockup does not give.
3. The saved state: the amber dot stays in the session button and the status
   bar still reads "Saved · rN"; the words are the tooltip, the accessible
   name and the menu's first line. Read strictly, acceptance item 2 of
   `m5c-ui-start-projects` asks for words in place of both (UI redesign 11.1,
   "The saved state in words").
4. The fidelity run makes its seeded project folders at the system drive's root
   on Windows (`C:\siann-fidelity-*`), so that no user name is in a
   screenshot; a run that is killed leaves them there.
5. The fidelity run has no state for `mixconsole-a` (two racks at 372 px, the
   strips scrolled under the pinned master, a selected strip): only the tour
   shoots them (72 to 74), one locale per run.
6. A bus cannot be renamed from the keyboard: its name tag takes the focus and
   selects, but the rename is a double-click only.
7. A project on a network share cannot be created or listed: the shell refuses
   a share path as the engine's `session.create` does (UI redesign 11.1,
   "Paths from the renderer").

## After m5c-ui-toolbar-ruler (decided in its spec check)

1. The hint line's "Right-click: menu" (toolbar-a's `#hintLine`) is left to
   `m5c-ui-clips-automation`, which owns the clip menu it names; until then the
   line names the tool, its sentence and the previous and next tool keys.
2. The ruler's "Seconds" (ruler-markers' menu, drawn disabled "not supported by
   the ruler yet") is phase 3: the ruler reads bars and beats only, and the menu
   leaves both the Bars + Beats check and Seconds out rather than show an item
   that does nothing.

## After m5c-ui-inserts (decided in its spec check)

Engine additions the plugin picker and the slots of `m5c-ui-inserts` would use
(UI redesign 11.1, "Inserts and the plugin picker"). Item 9 of "Later: from the
plan phase of M5b" (several plugins in one library) stays open.

1. `plugin.registry` does not report the folders it scans, so the picker's
   "No plugins found" state names the formats and leaves out the folder's path
   line that `inserts-states` draws (D8).
2. `plugin.approve` does not load a slot that is already missing:
   `PluginInstanceTable::sync` keeps an entry whose plugin is unchanged
   (`native/libs/playback/src/plugin_instances.cpp`), so the approval takes
   effect at the next instantiate or relaunch, and the slot's menu says "Allowed.
   It loads after SIANN restarts." (D10). Loading at once needs the engine to
   retry a missing slot after an approval.
3. There is no `plugin.move`: an insert cannot be moved in its chain (11.3,
   "moving an insert"); Replace is `plugin.remove` and `plugin.insert` in one
   `command.execute`, which drops the old slot's automation lanes (D7).

## After m5c-ui-channel-inspector (decided in its spec check)

For the maintainer (UI redesign 11.1, "The Channel zone and the Inspector", (d) and (i)):

1. The Channel zone and the Inspector sharing one place under 1360 px (mix-ai
   report, section 4) is not built: the give-way order of UI redesign 2.3 keeps the
   event display's minimum, and 6A removes the left zone's tab row that would
   switch them. Whether a window under 1360 px should show one of the two with a
   tab between them is the maintainer's choice.
2. The Inspector's empty state has no "select previous / next track" key row: the
   preset has no such command (Up and Down are the take lanes'). The row comes
   with the command.

## After m6c-ui-master-channel (recorded in fix round 2 of its review)

The master's M, insert rack and e landed without ghosts; the narrowing is
stated in UI redesign 4.2 (its list of ghost rules) and in 10.11, 28 (its last
bullet):

1. A plan's `master.set_mute` draws no ghost on the master's M (no dashed ring
   and no step badge, as a track's M has): `plans/ghosts.ts` has no master mute
   ghost, and the step shows only in the plan card ("Mute the master").
2. A plan's `plugin.insert`, `plugin.remove` and `plugin.set_bypass` on a master
   slot draw no slot ghost in the master's rack (the track racks' dashed slot,
   dimmed slot and bypass ring): `slotGhosts` reads a track's steps only.

## Where tests run

- GitHub Actions is the required gate. It has no audio device and no third-party
  plugin.
- The maintainer's Windows machine runs real VST3s (`SIANN_TEST_VST3`) and Docker
  for Linux. A shell from Git Bash hides Windows error dialogs; to see what CI sees,
  start the process with `SetErrorMode(0)`.
- A Claude session on the maintainer's Mac (`siann-macos`) builds and tests on
  request, without commit or push rights.
- A self-hosted GitHub runner is not used: the repository is public, so a pull
  request could run code on the maintainer's machine.

# Protocol plugins v0

The plugin methods of the native protocol server (architecture spec, "siann-protocol", Protocol v0 items 18, 19, 20 and 21; "Commands and jobs", Jobs v0, plugins; m4-plugin-node). They reach the engine through `ServerOptions::pluginPort` (`protocol::PluginPort`, implemented by the engine host). Without a port they answer `not_supported`. Every method runs on the command thread, honours `expectedRevision` and the idempotency cache, and is listed in `engine.capabilities`' `methods`. None is an MCP tool yet ([Protocol MCP v0](protocol-mcp-v0.md) is unchanged).

## Session document

A plugin insert is a `plugin_slot` entity (`siann.entity.plugin_slot.v1`):

```json
{"schema": "siann.entity.plugin_slot.v1", "id": "slt_1", "trackId": "trk_1", "format": "clap",
 "uid": "org.siann.test-plugin", "name": "SIANN Test Plugin", "path": "/Library/Audio/Plug-Ins/CLAP/x.clap",
 "stateBlob": "sha256:<64 hex>", "bypass": false}
```

`stateBlob` is `null` or the hash of a file in `<bundle>/blobs/<hex>`. A bus's slot (m5b-engine-buses-sends) carries `busId` in place of `trackId`, and the bus lists it in its `inserts`; `plugin.insert` takes exactly one of `trackId` or `busId` (`invalid_params` otherwise), and `bus.remove` removes the bus's slots. A master's slot (m6c-engine-master-channel) carries `"master": true` in place of either, written only as `true` (`"master": false` or two owners is `invalid_field`), and the master lists it in its `inserts` ([Protocol engine v0](protocol-engine-v0.md), The master as a channel); `plugin.insert {master: true, index, slotId, descriptor, stateBlob}` declares `{master:master, plugin_slot:<id>}`, and `plugin.remove` of the master's last slot removes the master entity when it is otherwise at its defaults. A track lists its slots in order in `inserts`; the field (and the document's `pluginSlots` table) is omitted when empty, so documents without plugins keep their hashes. Commands: `plugin.insert {trackId, index, slotId, descriptor: {format, uid, name?, path?}, stateBlob}` (index clamps to the end), `plugin.remove {slotId}`, `plugin.set_bypass {slotId, bypass}`; `track.remove` removes the track's slots.

A slot may name the channel whose post-fader signal keys the plugin (m6c-sidechain): `"sidechain": {"trackId": "<id>"}` or `"sidechain": {"busId": "<id>"}`, omitted while it has none, set with `plugin.set_sidechain {slotId, source}` ([Protocol engine v0](protocol-engine-v0.md), Sidechain). The host gives the key to the plugin's second audio input, its sidechain port, by port: the main signal fills the first input channel for channel, the key the second (a mono sidechain port takes the mean of left and right), and any other input channel gets silence; JUCE's formats (VST3, AU) get their second input bus enabled only while the slot has a `sidechain`, and put back as the plugin had it when the key goes, so an unkeyed slot runs the plugin with the buses it has always had; the change re-prepares the plugin (its blocks pass their input through for that moment and its delay lines start empty). The `sidechain` capability says the port is usable: a CLAP has a second audio input port; a VST3 or AU has a second input bus that is enabled, or that the plugin let the host enable with at least one channel when the host tried at load. A plugin whose capabilities report no `sidechain` (one that refuses its sidechain bus included), or a bypassed slot, gets no key.

## plugin.instantiate

Params `{trackId, index, descriptor: {format, path?, uid?, name?}, stateBlob?}`. `index` is a non-negative integer, `format` one of `clap`, `vst3`, `au`, `lv2`, and the descriptor needs a `path` or a `uid`; anything else is `invalid_params`, and so is a UNC `path` (`\\server\share`, `//server/share`) or one inside the session bundle, refused before any plugin host is reached. An unknown track is `not_found`. In place of `trackId` the params may carry `busId` (m5b-engine-buses-sends): exactly one of the two, `invalid_params` otherwise, an unknown bus `not_found`; a bus's plugin runs on two channels and the job completes with a `plugin.insert` carrying `busId`. The master is a third owner (m6c-engine-master-channel): `"master": true` in place of both, exactly one of the three, `invalid_params` otherwise (`"master": false` included); the master's plugin runs on two channels, before the master gain, and the job completes with a `plugin.insert` carrying `"master": true`. The registry and approval rules below are the same for every owner. The plugin comes from the registry (below): with a `path`, the registered install at that path, which must be approved; with a `uid` and no path, its one approved install.

A job that runs inside the request: the engine instantiates the plugin, the server writes its default state durably to `<bundle>/blobs/<sha256 hex>` (or keeps the `stateBlob` it was given, which must already be in the bundle), and commits `plugin.insert` with the next free slot id `slt_<n>`; `session.changed` follows the response. The instance enters the engine's instance table, so the next compile reuses it.

```json
{"jobId": "job_3", "kind": "plugin.instantiate", "state": "done",
 "result": {"revision": "r7", "slotId": "slt_1",
            "descriptor": {"format": "clap", "uid": "org.siann.test-plugin", "name": "SIANN Test Plugin", "path": "..."},
            "stateBlob": "sha256:...", "latencyFrames": 64, "tailFrames": 0,
            "capabilities": {"sampleAccurateParameters": true, "midiInput": false, "midiOutput": false,
                             "sidechain": false, "variableLatency": true, "editor": false}}}
```

A plugin that does not load answers `{jobId, kind, state: "failed", error: {code, message}}` with the PluginError code (`plugin_not_registered`, `plugin_not_approved`, `plugin_not_found`, `plugin_load_failed`, `no_plugin_host` for `vst3` and `au` in a core-only build) and commits nothing. `job.status {jobId}` returns the same object.

## plugin.registry, plugin.approve

A session never chooses what code loads (Protocol v0 item 21; m5-plugin-registry). The engine keeps a registry of plugin installs keyed by `{format, path}`, filled at launch from the platform's standard plugin directories and every `--plugin-dir <dir>` without running any plugin code, each install carrying the uid, name and approval the `--plugin-registry <file>` JSON file holds for its path. `uid` is `null` until the install has been probed.

`plugin.registry {}` returns every install that may load while the bound session is served: one inside that session's bundle (after `session.open` rebinds to a bundle holding a registered install) or on a share is left out.

```json
{"plugins": [{"format": "clap", "path": "C:/Program Files/Common Files/CLAP/x.clap", "uid": "org.siann.test-plugin",
              "name": "SIANN Test Plugin", "approved": true},
             {"format": "clap", "path": "C:/Program Files/Common Files/CLAP/y.clap", "uid": null, "name": "y", "approved": false}]}
```

`plugin.approve {format, path, approved, uid?}` sets the flag and returns the install's entry. `format` is one of `clap`, `vst3`, `au`, `lv2`, `path` a string, `approved` a boolean and `uid`, when given, a non-empty string; anything else is `invalid_params`. A path the registry does not hold is `plugin_not_registered`. Approving an install whose uid is not known probes it first (`scanPath`, which runs its code: the user chose that by approving); a probe that fails answers its PluginError code (`plugin_not_found`, `plugin_load_failed`) and leaves the install unapproved. `approved: false` needs no probe. The file is written atomically on every change, and the flag takes effect at the next instantiate or relaunch. A library holding several plugins (a VST3 shell, a CLAP with several descriptors) is one install, approved as the plugin `uid` names: approving it without a `uid` is `invalid_params` naming the uids it holds, and a `uid` it does not hold is `plugin_not_found`; either leaves the install as it was. A `uid` other than the one recorded probes the library again and moves the install to that plugin, so one plugin of such a library is approved at a time. A `uid` is checked against a one-plugin library too.

LV2 installs are per plugin (m7-headless-host). An LV2 `path` is a bundle directory, and a bundle usually holds several plugins, so an LV2 install is keyed by `{path, uid}`, the `uid` being the plugin's URI: `plugin.registry` lists each plugin of a bundle as an entry of its own, with its `uid` from the start (the scan reads it from the bundle's Turtle, which runs no code), and each is approved, withdrawn and loaded independently of the others. `plugin.approve` for `lv2` takes the `uid` that names the plugin; without one it means the bundle's plugin when the bundle holds exactly one, and is `invalid_params` naming the uids when it holds several; a `uid` the bundle does not hold is `plugin_not_found`. Approving reads the bundle's Turtle again, so a plugin that is no longer there answers `plugin_not_found` and stays unapproved. `plugin.instantiate` with an LV2 `path` chooses among the bundle's installs by `uid` in the same way: a `uid` the bundle does not hold is `plugin_not_found`, and a bundle of several without a `uid` is `plugin_not_registered` naming the ambiguity. The registry file holds one entry for each approved LV2 plugin.

What an LV2 load runs: the approved bundle's own library and nothing else. The host reads every bundle apart from the others, so a bundle in `LV2_PATH` or a `--plugin-dir` that declares the same plugin URI changes neither what is listed for the approved bundle nor what loads from it; a plugin whose `lv2:binary` resolves (links included) to a file outside its bundle's directory, or to a refused path, is `plugin_load_failed` before any of its code runs; and a bundle inside the session bundle or on a share is not read at all.

Every load goes through the registry: the live instance table, `render.start`'s instances and `plugin.instantiate`. A slot resolves by `{format, uid}` to the approved installs with that uid. One is the one that loads; between several, the slot's `path` chooses, and without a match the slot is missing with `plugin_not_registered` naming the ambiguity. With none, the slot is missing with `plugin_not_approved` when an unapproved install of the uid (or at the slot's path) is registered, and `plugin_not_registered` otherwise. The slot's `path` is a hint and never opened by itself: a UNC or device hint (`unc_path`: `\\server\share`, `//server/share`, `\\?\...`, `\\.\...` or `\??\...` with either separator, and on Windows any root name that is not a drive letter and one leading separator then a segment of dots or question marks, such as `\.\pipe\x` or `\?\C:\x`), a hint inside the session bundle (`inside_bundle`) or a path that is no registered install's (`unregistered_path`) is ignored, and the `plugin_not_registered` message names that reason. The installs themselves follow the same rule: a library found inside the session bundle or on a share (through a `--plugin-dir` that holds the bundle, or a standard location such as a `CLAP_PATH` entry) is not registered, and `plugin.approve`, `plugin.instantiate` and every slot load refuse an install whose own path is refused with `plugin_not_registered`, before the library opens. A missing slot passes audio through and keeps its `stateBlob`.

Both methods run on the command thread, honour `expectedRevision` and the idempotency cache, are listed in `engine.capabilities`' `methods`, and answer `not_supported` without a port. `plugin.approve` is not an MCP tool, and neither is `plugin.registry`: an agent must not choose what code loads, so `tools/list` has no tool for them and an MCP request naming them is refused.

The `--plugin-registry` file:

```json
{"schema": "siann.plugin_registry.v0",
 "plugins": [{"format": "clap", "path": "...", "uid": "org.siann.test-plugin", "name": "SIANN Test Plugin", "approved": true}]}
```

A file that does not parse, or does not have this shape, is one diagnostic line and an empty registry; the next approval rewrites it.

A state blob names a file only as `sha256:` followed by 64 lowercase hex digits; any other value (`sha256:../../x`, uppercase hex, a bare hash) is `bad_state` for the slot and reads nothing outside `<bundle>/blobs`.

## plugin.open_editor, plugin.close_editor

Params `{slotId}`. Result `{slotId, editorOpen, nativeHandle}`, `nativeHandle` the editor's top-level window as a decimal string (`"0"` when closed). On Windows the window is owned by the engine's `--owner-window`. Errors: `not_found` (no such slot), `plugin_missing` (the slot's plugin did not load), `editor_failed` (no editor, or a CLAP plugin in the headless engine, which has no window to embed into), `no_plugin_host`.

CLAP editors open on the desktop target (m5-clap-editor-window): the plugin's gui extension embeds into a top-level window the engine supplies, sized to the plugin and resized when the plugin asks. A window closed from its title bar leaves `editorOpen` false (and `nativeHandle` `"0"`) in the next result.

## plugin.set_parameter

The live parameter path for a hosted plugin (Protocol v0 item 20; m4-crash-recovery). Params `{slotId, paramId, value}`: `paramId` is a string, the `id` the instance's parameter list reports (for a CLAP plugin its decimal `clap_id`, not its index or name); `value` is a normalized number from 0 to 1. Result `{slotId, paramId, value}`.

```json
{"slotId": "slt_1", "paramId": "8890", "value": 1}
```

It mutates no document, commits no revision, is not journaled and sends no `session.changed`: the value lives in the instance until its state is next captured, so after a crash the relaunched engine has the last durable revision and never re-runs the change. A CLAP slot gets it through the control dispatcher (`controlInbox`, then `paramInbox`) as a parameter event at offset 0 of its `PluginNode`'s next processed block (a live value has no timeline position; the sample accuracy of the Automation precision table is about lane points); while the transport is stopped no block runs the plugin, and the value lands at the first one played. The node keeps the latest value of each parameter until then, with room for every parameter the instance listed when it was installed, so no number of parameters set while stopped drops one; a parameter the plugin added after install goes through `PluginControl::setParameter`, which CLAP also delivers by the next block. A VST3 or AU slot gets it through `PluginControl::setParameter` on the engine's main thread, never from the audio thread (the block events a JUCE instance applies are a lane's, Automation precision).

Errors: `invalid_params` (a missing or non-string `slotId` or `paramId`, a `value` that is not a number from 0 to 1), `not_found` (no such slot, or a `paramId` the instance does not list), `plugin_missing` (the slot's plugin did not load), `queue_full` (the command inbox is full), `not_supported` without a port.

## engine.status plugins[]

With a plugin port, `engine.status` adds one entry per slot of the heard document:

```json
{"slotId": "slt_1", "trackId": "trk_1", "format": "clap", "uid": "...", "state": "running",
 "capabilities": {...}, "latencyFrames": 64, "tailFrames": 0, "callbacks": "4096", "xruns": "0",
 "maxCallbackMicros": 85.2, "unmeasuredCallbacks": "0", "midiOutputOverflows": "0", "midiOutputSysex": "0"}
```

Counters run since the instance was created, from its `PluginNode`'s own callback timer; counters are decimal strings and `maxCallbackMicros` a number. `midiOutputOverflows` counts the blocks whose MIDI or note output went past the 2048 events an instance takes in one block (Steinberg's limit, for every format); the events past it are lost. `midiOutputSysex` counts the sysex events in the plugin's output one by one, whether or not the block's list took them (ADR-0018, Amendment 3): for a VST3 or AU, the sysex messages in the `juce::MidiBuffer` after `processBlock`, each of which JUCE's wrapper allocated for on the audio thread (`MidiMessage::createSysExMessage` for a VST3, `MidiDataConcatenator` for an AU), the accepted plugin-caused allocation; for a CLAP plugin, its `CLAP_EVENT_MIDI_SYSEX` pushes, which allocate nothing. A climbing `midiOutputSysex` on a VST3 or AU says that plugin allocates inside its block. The output is dropped after counting. `error {code, message}` is there when something went wrong: a `missing` plugin's reason, or `state_missing` for a `running` plugin whose blob was not in the bundle (it loaded with its default state). A missing plugin's `capabilities`, `latencyFrames`, `tailFrames` and counters are `null`; it passes audio through and its slot keeps its `stateBlob`.

## engine.capabilities: the plugins feature

The method's params, result and errors are in [Protocol core v0](protocol-core-v0.md). `features.plugins` is `false` without a port, otherwise `{formats: ["clap", ...], flags: ["sampleAccurateParameters", "midiInput", "midiOutput", "sidechain", "variableLatency", "editor"]}`.

## Automation precision

How exactly a lane's value reaches what it automates (m6a-precision; architecture spec, "Automation", "Precision contract" and its M6a amendments). `engine.capabilities` reports it as `features.automation.precision`, an object with `builtin` and one key per format in `features.plugins.formats`; the MCP tool `describe_capabilities` returns the same object. Each instance's `capabilities.sampleAccurateParameters` (`plugin.instantiate`, `engine.status plugins[]`) is the per-slot fact behind its format's row.

| Target | Precision |
|---|---|
| `builtin` | `sample` |
| `clap` | `sample` |
| `vst3` | `block` |
| `au` | `block` |
| `lv2` | `block` |

- `sample`: every lane point lands on its own sample after delay compensation, whatever the block size, offline and realtime alike. Built-in targets (gain, pan, level) evaluate per sample. A CLAP plugin gets one parameter event at offset 0 of each block and one at the offset of every point inside the block (a linear segment between points is stepped once per block, its corners exact); past 1024 events a block beyond one per parameter, a parameter's newest value lands at the start of the next block.
- `block`: the lane is evaluated at the block's first sample and applied before the plugin processes that block, so a point at sample `n` is heard from the first block start at or after `n`, late by less than one block, and the result is identical offline and realtime at one block size. JUCE hosts VST3 and AU this way: the adapter sets a VST3 parameter's value (lock-free) and an AU's with `AudioUnitSetParameter` before `processBlock`. The headless host's LV2 adapter does the same through the plugin's control ports, which hold one value per `run()` (m7-headless-host).

For a plugin, "its own sample" is the plugin's input: a point reaches the plugin with the audio of its timeline sample, after the delay compensation in front of the plugin. The plugin's own latency `L` is not compensated for its parameter events (the host cannot know where inside that latency the plugin applies a value): a plugin that applies the value to its delayed output, as `siann_test_plugin`'s gain does (`L` = 64), is heard `L` samples earlier in the compensated render, from `n - L`; one that applies it to its input is heard from `n`. A built-in lane on the same track evaluates behind the plugin and lands on `n`.

A lane on a plugin parameter targets `plugin_slot:<id>` with the instance's parameter id ([Protocol engine v0](protocol-engine-v0.md), Automation lanes). While it reads, a `plugin.set_parameter` value for that parameter, or the plugin's own edit of it, is overwritten by the next block.

## render.start: a render's own plugin instances

The method's params, result and errors are in [Protocol core v0](protocol-core-v0.md), Job methods. With a port and plugin slots in the document, the request instantiates one instance per slot from its state blob before the job is queued; the offline-render thread drives those, never the live graph's. A slot whose plugin does not load renders dry. After the job ends, the command thread destroys the set on its next pump.

A slot with a sidechain (m6c-sidechain) carries it in its `engine.status plugins[]` row as in the entity, `{trackId}` or `{busId}`, and leaves it out otherwise. A bus's slot in `engine.status plugins[]` carries `busId` in place of `trackId` (m5b-engine-buses-sends), and a master's slot `"master": true` (m6c-engine-master-channel); the rows list the tracks' slots in track order, then the buses' in bus order, then the master's in `inserts` order. `plugin.set_bypass`, `plugin.remove`, `plugin.open_editor` and `plugin.close_editor` take a master's slot by its `slotId` like any other.

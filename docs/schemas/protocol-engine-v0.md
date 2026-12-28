# Protocol engine v0

The transport, status and device methods of the native protocol server, and what `session.open` and the bundle lock do in `siann-engine` (architecture spec, "siann-protocol", Protocol v0 items 16, 17, 18, 22 and 42; "Process model"; "Session bundle"; m4-engine-device and m5-engine-sessions-devices). They reach the engine through `ServerOptions::transportPort` (`protocol::TransportPort`, implemented by `EngineHost` in `native/apps/engine`). Without a port they answer `not_supported`. Every method runs on the command thread, honours `expectedRevision` and the idempotency cache, and is listed in `engine.capabilities`' `methods`. Each is also an MCP tool ([Protocol MCP v0](protocol-mcp-v0.md)): `play`, `stop`, `locate`, `set_cycle`, `set_click`, `set_punch`, `set_preroll`, `set_count_in`, `engine_status`, `list_devices` and `list_midi_inputs` in the propose scope, `select_device` and `select_midi_inputs` in the trusted scope. The recording methods (m5b-engine-record, Protocol v0 item 28) go through `ServerOptions::recordPort` (`protocol::RecordPort`, also implemented by `EngineHost`): see [Recording](#recording).

## Transport

| Method | Params | Result |
|---|---|---|
| `transport.play` | `{}` | `{playing, position, cycle, click}` |
| `transport.stop` | `{}` | `{playing, position, cycle, click}` |
| `transport.locate` | `{frames: "<decimal>"}` | `{playing, position, cycle, click}` |
| `transport.set_cycle` | `{enabled: bool}` | `{playing, position, cycle, click}` |
| `transport.set_click` | `{enabled: bool, gainMilliDb?: int}` | `{playing, position, cycle, click}` |
| `transport.set_punch` | `{in: bool, out: bool}` | `{playing, position, cycle, click, punch, preroll, countIn}` |
| `transport.set_preroll` | `{enabled: bool, bars?: int}` | `{playing, position, cycle, click, punch, preroll, countIn}` |
| `transport.set_count_in` | `{enabled: bool, bars?: int}` | `{playing, position, cycle, click, punch, preroll, countIn}` |

`position` is a decimal string of session frames, `cycle` a boolean and `click` `{enabled, gainMilliDb}`. A locate reports its target at once; the playhead reaches it when the butler is ready. Without a running device each answers `no_device` with the reason as the message. A `frames` that is missing or not a non-negative decimal string is `invalid_params`.

Since m5b-engine-record every transport result also carries `recording` (a boolean) and `armed` (the armed track ids, in id order), and `transport.stop` ends a recording before it stops; its revision follows a moment later, with `committing` true until then (see [Recording](#recording)). Since m5b-engine-punch-count-in every transport result also carries `punch: {in, out}`, `preroll: {enabled, bars}` and `countIn: {enabled, bars}` ([Punch, pre-roll and count-in](#punch-pre-roll-and-count-in-m5b-engine-punch-count-in-protocol-v0-item-34)).

### Cycle and click (m5-ui-engine-loop-click, Protocol v0 item 26)

`transport.set_cycle` turns cycle playback on or off: while on and the heard document has a `locators` entity, playback wraps from `right` to `left` sample-accurately (architecture spec, "Realtime data flow", "Cycle"). With no locators it has no effect; a playhead already at or past `right` when cycle is enabled plays on. `transport.set_click` turns the metronome on or off: a click generated from the tempo map, added to the device output after the master meter and never part of a render. `gainMilliDb` is an integer in [-60000, 0] (default -12000); omitted, the current gain is kept. A non-boolean `enabled`, or a `gainMilliDb` that is not an integer in range, is `invalid_params`. Neither creates a revision.

The locators themselves are document data, set with the command `session.set_locators {left: "<decimal>", right: "<decimal>"}` through `command.execute` (or a plan, or MCP `execute`): `0 <= left < right <= 2^42`, otherwise `invalid_locators`; a value that is not a decimal string is `invalid_params`. The entity is `{schema: "siann.entity.locators.v1", id: "locators", left, right}`, ref `locators:locators`, absent until first set.

`transport.changed {cycle, click: {enabled, gainMilliDb}}` is published to every subscribed connection when either value actually changes, whoever asked ([Protocol events v1](protocol-events-v1.md)); repeating the current value publishes nothing.

The engine host keeps both flags across `engine.select_device`. The cycle flag is written into the bundle's checkpoint (`transport: {cycle}`) with every checkpoint write, and `session.open` takes the opened bundle's flag; the click state is not stored. `engine.capabilities` reports `features.locators: true` and `features.cycle`, `features.click` true when a transport port is present.

### Punch, pre-roll and count-in (m5b-engine-punch-count-in, Protocol v0 item 34)

Three engine states that shape the next recording (architecture spec, "Recording"). None creates a revision; each answers `not_supported` without a transport port and `no_device` without a running device, as `transport.set_cycle` does.

- `transport.set_punch {in, out}`: two booleans, both required. The punch range is the document's `locators` entity, never a second range; with no locators the flags have no effect. With punch in on and the playhead before `left`, a recording starts capturing at `left` (playback runs from the playhead); with punch out on, it ends at `right` and playback runs on: the take holds exactly the input frames that land in `[left, right)`, to the sample, and an audio track's auto monitoring switches at the same frames (an instrument track's MIDI thru is open from the record press and closes at the punch-out, `engine.select_midi_inputs`). At the punch-out the recording ends as `transport.record {enabled: false}` does (`endedBy: "stop"`, one revision).
- `transport.set_preroll {enabled, bars?}`: when a recording starts from a stopped transport with pre-roll on, playback starts `bars` bars (four quarter notes each) before the record position on the tempo map, clamped at 0; capture still begins at the record position.
- `transport.set_count_in {enabled, bars?}`: when a recording starts from a stopped transport with count-in on, the engine plays `bars` x 4 clicks with the transport held at the position playback starts from, then starts on the next beat within one sample. The count-in click sounds even when the metronome is off, at the click's gain, and never reaches a take or a render. `transport.stop` during it ends the recording with empty takes.

`bars` is an integer in [1, 8]; omitted, the current value is kept (defaults: pre-roll 1, count-in 2). A missing or non-boolean flag, or a `bars` that is not an integer in range, is `invalid_params`. Every transport result and `engine.status` carry the three states:

```json
{"playing": false, "position": "0", "cycle": false, "click": {"enabled": false, "gainMilliDb": -12000},
 "recording": false, "armed": [], "punch": {"in": true, "out": true},
 "preroll": {"enabled": false, "bars": 1}, "countIn": {"enabled": true, "bars": 2}}
```

`transport.changed` carries all five fields and is published when any of them actually changes ([Protocol events v1](protocol-events-v1.md)). The engine host keeps the three states across `engine.select_device`; the punch flags are written into the checkpoint with the cycle flag (`transport: {cycle, punch: {in, out}}`) and `session.open` takes the opened bundle's; pre-roll and count-in are not stored. `engine.capabilities` lists the three methods and reports `features.punch`, `features.preroll` and `features.countIn`, true when `features.recording` is. With punch out applying a recording never loops; "Recording" below has loop recording.

### Master gain (m5b-engine-master, UI redesign E-11)

The master gain is document data, set with the command `master.set_gain {gainMilliDb}` through `command.execute` (or a plan, or MCP `execute`); it is not a transport method and needs no port. `gainMilliDb` is an integer in the track gain's range, `-144000..24000`, or `-2147483648` (minus infinity), otherwise `invalid_gain`; a value that is not an integer, or an extra field, is `invalid_params`. The entity is `{schema: "siann.entity.master.v1", id: "master", gainMilliDb}`, ref `master:master`, present only while the gain is not 0 dB: `master.set_gain 0` removes it, so the document hashes as it did before the first set, and `plan.preview` shows `before: null` on the first set and `after: null` on the set back to 0. The command declares exactly `{master:master}`, so it never makes a rename or tempo plan stale. Setting 0 while the entity is absent is a revision with an empty diff, as `track.set_gain` to the value already set is.

The gain applies to the sum of the tracks, before the master meter (meter key `master`), the click and device-side SRC (architecture spec, "Master path"); an offline render applies the same gain, so offline and realtime renders agree. The master gain is also a gesture target, `{ref: "master:master", param: "gain"}` ([Protocol gestures v0](protocol-gestures-v0.md)). `engine.capabilities` lists `master.set_gain` in `commands` and reports `features.masterGain: true`.

#### The master as a channel (m6c-engine-master-channel)

The master also has a mute and plugin slots; it still has no pan. The mute is set with the command `master.set_mute {muted}` through `command.execute`, a plan or MCP `execute`: `muted` a boolean, anything else (or an extra field) `invalid_params`. It is one revision on the master entity, declares exactly `{master:master}` and is undone and rolled back like `master.set_gain`. The entity gains two optional fields, `{schema, id: "master", gainMilliDb, mute?, inserts?}`: `mute` written only as `true`, `inserts` (the master's plugin slot ids in signal order) only while not empty; `mute: false`, an empty `inserts` or a field of another kind is `invalid_field`. The entity is present while the gain is not 0 dB, the master is muted or it has inserts, so a master at 0 dB, unmuted and without inserts is absent (`invalid_master` if stored) and every command that brings it back to those defaults (`master.set_gain 0`, `master.set_mute false`, `plugin.remove` of its last slot) removes it. A document without either field reads and hashes as before; the feature adds no document format (the engine writes the current one, `siann.session_document.v7` since m6c-groups-vca) and the entity schema stays `siann.entity.master.v1`.

A muted master outputs silence, realtime and offline, while every meter before it, the tracks' and the buses', keeps running; the master meter reads the muted output, and the click is not muted (it joins after the master meter). The mute is a parameter of the master fader, so a `master.set_mute` during playback changes no graph. A plugin slot belongs to the master with `"master": true` in place of `trackId` or `busId` ([Protocol plugins v0](protocol-plugins-v0.md)); the master's inserts run in order on the stereo sum, before the master gain, its mute and the master meter, and their latency is part of the monitored path (the same compensation a bus's inserts get). The mute is not a gesture target: a master gesture still takes only `gain`. `engine.capabilities` lists `master.set_mute` in `commands` and reports `features.masterMute: true` and `features.masterInserts: true`.

### Clip fades (m5b-engine-clip-fades, UI redesign UR-6, Protocol v0 item 30)

Fades are document data, set with the command `clip.set_fade {clipId, fadeIn?, fadeOut?}` through `command.execute`, a plan or MCP `execute`; there is no method and no MCP tool of its own. Each side is `{length, curve}`: `length` in media frames as a decimal string, `"0"` removing the side; `curve` `"linear"` or `"equal_power"`. At least one side is given; an omitted side is unchanged. A missing side, a bad curve, a length that is not a non-negative decimal string, or an extra field is `invalid_params`; `fadeIn.length + fadeOut.length` above the clip's `length` is `invalid_fade`; an unknown clip `not_found`. The command declares exactly `{clip:<id>}` and is one revision.

```json
{"method": "command.execute", "params": {"command": {"op": "clip.set_fade", "clipId": "clp_1",
  "fadeIn": {"length": "480", "curve": "linear"}, "fadeOut": {"length": "960", "curve": "equal_power"}}}}
```

The clip entity carries `fadeIn` and `fadeOut` only while their length is not 0, so a clip without fades hashes as before. `clip.trim` to a length shorter than the two fades shortens them in the same revision (the fade in keeps its length first, the fade out takes the rest; a side shortened to 0 is removed). Offline and realtime renders apply the same gain curve (architecture spec, "siann-graph and siann-engine"). `engine.capabilities` lists `clip.set_fade` in `commands` and reports `features.clipFades: true`.

### Clip mute (m6a-engine-clip-mute, the mute half of E-9, Protocol v0 item 36)

A clip's mute is document data, set with the command `clip.set_mute {clipId, muted}` through `command.execute`, a plan or MCP `execute`; there is no method and no MCP tool of its own. `muted` is a required boolean; a missing or non-boolean `muted` or an extra field is `invalid_params`, an unknown clip `not_found`. The command declares exactly `{clip:<id>}` and is one revision, journaled and undoable; setting the value the clip already has is a revision that changes nothing, as `clip.set_gain` with the same gain.

```json
{"method": "command.execute", "params": {"commands": [{"op": "clip.set_mute", "clipId": "clp_1", "muted": true}]}}
```

The clip entity (`siann.entity.clip.v1`) carries `muted` only as `true`; a clip that is not muted omits it, so it hashes as before, and a stored `muted: false` or non-boolean is refused when the document is read (`invalid_field`). Clip mute adds no document format: any version may carry it, and the engine writes the current one (`siann.session_document.v7` since m6c-groups-vca). A muted clip is silent in realtime playback and in an offline render, and the two null; it still counts for the render's default length. A mute edit during playback rebuilds the track's stream through the duck-and-swap recompile, without stopping the transport (architecture spec, "siann-graph and siann-engine"). `engine.capabilities` lists `clip.set_mute` in `commands` and reports `features.clipMute: true`; `command.list` lists it.

### Take lanes (m6b-clip-lane, Protocol v0 item 38)

A clip's take lane is document data, an integer from 0 to 255, set with `clip.set_lane {clipId, lane}` or given to `clip.place` as an optional `lane` (absent is 0) through `command.execute`, a plan or MCP `execute`; there is no method and no MCP tool of its own. A `lane` that is missing from `clip.set_lane` or is not an integer from 0 to 255, or an extra field, is `invalid_params`, an unknown clip `not_found`. `clip.set_lane` declares exactly `{clip:<id>}` and is one revision, journaled and undoable; setting the lane the clip already has is a revision that changes nothing. The other clip commands keep the lane.

```json
{"method": "command.execute", "params": {"commands": [{"op": "clip.set_lane", "clipId": "clp_1", "lane": 2}]}}
```

The clip entity (`siann.entity.clip.v1`) carries `lane` as a number only while it is not 0, so a clip on lane 0 hashes as before, and a stored `lane` of 0, outside 1 to 255 or not an integer is refused when the document is read (`invalid_field`). Take lanes add no document format: any version may carry the field. A lane changes no sound: overlapping clips are summed whatever their lanes, the take that is heard is the unmuted one, and a lane edit during playback does not recompile the graph (architecture spec, "siann-graph and siann-engine"). `engine.capabilities` lists `clip.set_lane` in `commands` and reports `features.clipLanes: true`; `command.list` lists it.

### Instrument tracks and MIDI clips (m6b-midi-model, Protocol v0 item 40)

Instrument tracks and MIDI clips are document data, changed with commands through `command.execute`, a plan or MCP `execute`; there is no method and no MCP tool of their own. A track's `kind` is `"audio"` or `"instrument"`, always in its JSON. An instrument track holds MIDI clips and no audio clips; it may carry `midiInput: {port, channel}` (omitted while absent), `port` an integer from 0, an index into the engine's open MIDI inputs, `channel` 0 for every channel or 1 to 16.

The entity (architecture spec, "siann-model", M6b MIDI in the document) is `{schema: "siann.entity.midi_clip.v1", id, trackId, position, length, events, lane?, muted?}`, ref `midi_clip:<id>`: `position` `{domain: "music", value}` and `length`, ticks as decimal strings with `0 <= value`, `1 <= length` and `value + length <= 2^42`; `lane` 1 to 255, omitted while 0; `muted` only as `true`. `events` is a list of at most 65,536 `["<tick>", status, data1, data2]`: the tick a decimal string relative to the clip's start, non-decreasing, `0 <= tick <= length`; `status` 128 to 239 (0x80 to 0xEF); `data1` and `data2` 0 to 127, `data2` 0 for a program change (0xC0) and a channel pressure (0xD0). The pairing of note-ons and note-offs is not checked. The document's `midiClips` table is sorted by id and omitted while empty; MIDI clips need document format `siann.session_document.v6` or later (the engine writes v7 since m6c-groups-vca) and every earlier bundle reads unchanged.

| Command | Params | Declares |
|---|---|---|
| `track.add` | `{trackId, name, channels, index?, kind?}`, `kind` `"audio"` (the default) or `"instrument"` | the root, the track |
| `track.set_midi_input` | `{trackId, input: {port, channel} \| null}` | the track |
| `midi_clip.place` | `{clipId, trackId, position, length, events, lane?, muted?}` | the MIDI clip |
| `midi_clip.remove` | `{clipId}` | the MIDI clip |
| `midi_clip.move` | `{clipId, position, trackId?}` | the MIDI clip |
| `midi_clip.set_events` | `{clipId, events}` (replaces the whole list) | the MIDI clip |
| `midi_clip.set_mute` | `{clipId, muted}` | the MIDI clip |

```json
{"method": "command.execute", "params": {"commands": [
  {"op": "track.add", "trackId": "trk_keys", "name": "Keys", "channels": 2, "kind": "instrument"},
  {"op": "midi_clip.place", "clipId": "mcl_1", "trackId": "trk_keys",
   "position": {"domain": "music", "value": "0"}, "length": "3840",
   "events": [["0", 144, 60, 100], ["3840", 128, 60, 0]]}]}}
```

A used clip id is `already_exists`, an unknown clip or track `not_found`; anything else the rules refuse is `invalid_params`. So are `clip.place`, `clip.move` and `track.set_input` (null included) naming an instrument track, and `midi_clip.place`, `midi_clip.move` and `track.set_midi_input` (null included) naming an audio track. Each command is one revision, journaled and undoable. No command changes a MIDI clip's length (remove it and place it again) or a track's kind. `track.remove` removes the track's MIDI clips and declares them. A stored value of another shape is refused when the document is read (`invalid_field`), a range or a mix of kinds by its validation (`invalid_midi_events`, `too_many_events`, `invalid_track_kind`, ...). `record.arm` arms an instrument track on its `midiInput` (m6b-midi-record, Recording, MIDI takes). `engine.capabilities` lists the commands in `commands` and reports `features.midiClips: true`; `command.list` lists them.

#### Playback (m6b-midi-graph, Protocol v0 item 41)

MIDI clips play without a method of their own: `transport.play` and `render.start` play them, and `engine.capabilities` says so with `features.midiPlayback: true`, which agents read through `describe_capabilities`. The plugin in the first slot of an instrument track gets the events of the track's unmuted clips, each at its own sample, when the slot is not bypassed and the plugin's `capabilities.midiInput` is true ([Protocol plugins v0](protocol-plugins-v0.md)). Without such a plugin the track is silent, which is no error and counts nothing. Every stop, locate, cycle wrap and edit of the session ends the notes that sound (a bypassed plugin is silent and gets its note-offs when the bypass is taken off); a start inside a note does not sound it. The default length of a render counts MIDI clips, muted ones too. Events a full block had no room for are counted in `engine.status`, `midiEventsDropped`; a render does not report its own. What a MIDI input plays is in [engine.midi_inputs](#enginemidi_inputs).

### Groups and VCAs (m6c-groups-vca)

Groups and VCAs are document data, changed with commands through `command.execute`, a plan or MCP `execute`; there is no method and no MCP tool of their own (architecture spec, "siann-model", M6c `vca` and `group`). A VCA is `{schema: "siann.entity.vca.v1", id, name, gainMilliDb, mute}`, ref `vca:<id>`, with the track gain's range and JSON form. A group is `{schema: "siann.entity.group.v1", id, name, members, vcaId?}`, ref `group:<id>`: `members` a sorted, duplicate-free list of `track:<id>` and `bus:<id>` refs (possibly empty), `vcaId` omitted while the group has no VCA. A channel is in at most one group. The document's `vcas` and `groups` tables are sorted by id and omitted while empty; the document format is `siann.session_document.v7` and every earlier bundle reads unchanged.

| Command | Params | Declares |
|---|---|---|
| `vca.add` | `{vcaId, name}` (0 dB, not muted) | the VCA |
| `vca.remove` | `{vcaId}` | the VCA, and as cascades each group whose `vcaId` it clears |
| `vca.rename` | `{vcaId, name}` | the VCA |
| `vca.set_gain` | `{vcaId, gainMilliDb}` | the VCA |
| `vca.set_mute` | `{vcaId, mute}` | the VCA |
| `group.add` | `{groupId, name, members?, vcaId?}` (`vcaId` a VCA's id; `null` is `invalid_params`, leave the field out for no VCA) | the group |
| `group.remove` | `{groupId}` | the group |
| `group.rename` | `{groupId, name}` | the group |
| `group.set_members` | `{groupId, members}` (any order, stored sorted) | the group |
| `group.set_vca` | `{groupId, vcaId}` (`null` for none) | the group |
| `group.adjust_gain` | `{groupId, deltaMilliDb}` | every member, not the group |
| `group.set_mute` | `{groupId, mute}` | every member, not the group |
| `group.set_solo` | `{groupId, solo}` | every member, not the group |

```json
{"method": "command.execute", "params": {"commands": [
  {"op": "vca.add", "vcaId": "vca_1", "name": "Drums VCA"},
  {"op": "group.add", "groupId": "grp_1", "name": "Drums",
   "members": ["track:trk_kick", "track:trk_snare"], "vcaId": "vca_1"},
  {"op": "vca.set_gain", "vcaId": "vca_1", "gainMilliDb": -6000}]}}
```

A member is heard at its own gain (the static value, its lane's value or a write pass's override, clamped to its own range) plus its VCA's gain in dB, so the sum may pass +24 dB; a VCA at minus infinity or muted silences its members, a muted VCA a member track's sends too. A post-fader send follows the VCA's gain, a pre-fader send does not. A VCA command changes no member: no member's entity hash, journal diff or `session.changed` entry moves when a VCA does. `group.adjust_gain`, `group.set_mute` and `group.set_solo` are one revision each, so one undo restores every member; on a group with no members each is still one revision, which declares and changes nothing (an empty journal diff, the same document hash); `group.adjust_gain` leaves a member at minus infinity there and is `invalid_gain`, changing nothing, when any member would leave the gain range. A used id is `already_exists`; an unknown group, VCA or member `not_found`; a member that is in another group `group_conflict`; any other field, a duplicated member or a ref that is no track or bus included, `invalid_params`. `track.remove` and `bus.remove` drop the channel from its group and declare the group. `vca.set_gain`, `vca.set_mute` and `vca.rename` change the playing graph's parameters without a recompile; `vca.add`, `vca.remove` and every group structure command recompile it. `engine.capabilities` lists the thirteen commands in `commands`; `command.list` lists them.

### Sidechain (m6c-sidechain)

A plugin slot may name one channel whose signal keys the plugin: `sidechain` on the slot, `{"trackId": "<id>"}` or `{"busId": "<id>"}`, omitted while the slot has none (the slot's field, [Protocol plugins v0](protocol-plugins-v0.md)). It is document data, set with the command `plugin.set_sidechain {slotId, source}` through `command.execute`, a plan or MCP `execute`; there is no method and no MCP tool of its own. The document format stays `siann.session_document.v7`, and a document without the field reads and hashes as before.

| Command | Params | Declares |
|---|---|---|
| `plugin.set_sidechain` | `{slotId, source}`: `source` is `{trackId}`, `{busId}` or `null` (none) | the slot |

```json
{"method": "command.execute", "params": {"commands": [
  {"op": "plugin.set_sidechain", "slotId": "slt_comp", "source": {"trackId": "trk_kick"}}]}}
```

The key is the source's post-fader stereo signal, the signal its output carries, like a post-fader send at unity: the source's gain, pan, mute and VCA reach it, and a muted source keys silence. The engine aligns the key with the plugin's main input (the same compensation a summing input gets), so a keyed slot adds no latency of its own. The source feeds the slot's owner: X feeds Y when Y is X's output bus, the bus of one of X's sends (enabled or not) or the owner of a slot keyed by X, and no channel may feed itself, directly or through others; a `plugin.set_sidechain`, `bus.set_output`, `track.set_output` or `send.add` that would close such a loop is `routing_cycle` and changes nothing. A slot on the master may take any track or bus; the master is never a source. An unknown slot, track or bus is `not_found` (an empty id too, as a track or a bus of the kind the source named); a source with both keys, neither, another key or a value of the wrong kind is `invalid_params`. A stored document whose `sidechain` has an empty id does not load (`invalid_field`). `track.remove` and `bus.remove` clear the `sidechain` of every slot the removed channel keys and declare those slots as cascades. `plugin.set_sidechain` recompiles the playing graph. A plugin that has no usable sidechain port (its `sidechain` capability is false), or a bypassed slot, gets no key and sounds as it would unkeyed; the slot keeps its `sidechain`. For a VST3 or AU, giving a slot a key or taking it away enables or disables the plugin's sidechain bus, which re-prepares the plugin ([Protocol plugins v0](protocol-plugins-v0.md)). `engine.capabilities` reports `features.sidechain: true` and lists `plugin.set_sidechain` in `commands`; `command.list` lists it. The slot's row in `engine.status plugins[]` carries `sidechain` while it is set.

### Track notes (m5b-engine-track-notes, UI redesign UR-17)

A track's notes are document data, set with the command `track.set_notes {trackId, notes}` through `command.execute`, a plan or MCP `execute`; there is no method, no feature flag and no MCP tool of its own. `notes` is plain text of at most 16,384 UTF-8 bytes, stored byte for byte (tab, LF and CR kept, nothing normalised); another control character or a bidi formatting character (the display-unsafe set of plan metadata) is refused; `""` removes the field. A notes edit during playback does not recompile the graph. The command declares exactly `{track:<id>}` and is one revision, journaled and undoable (undo of the first set removes the field); `session.changed` lists `track:<id>` as `modified`, and `plan.preview` shows the track without `notes` before and with it after (or the reverse for `""`).

| Input | Code |
|---|---|
| `notes` longer than 16,384 bytes, not well-formed UTF-8 (RFC 3629), or with a control character other than tab, LF and CR (C0, DEL, C1) or a display-unsafe character (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069, U+2028, U+2029) | `invalid_notes` |
| `notes` not a string (`null` included), `notes` or `trackId` missing, another field | `invalid_params` |
| no track `trackId` | `not_found` |

```json
{"method": "command.execute", "params": {"commands": [{"op": "track.set_notes", "trackId": "trk_1",
  "notes": "Verse: double it.\nKeep the breaths."}]}}
```

The track entity (`siann.entity.track.v1`) carries `notes` only while it is set, so a track without notes hashes as before and every earlier bundle opens with its recorded hashes. `engine.capabilities` and `command.list` list `track.set_notes` in `commands`.

## engine.status

Params `{}`. Result:

```json
{"device": {"id": "fake", "sampleRate": 48000, "bufferFrames": 256, "inputLatencyFrames": 256, "outputLatencyFrames": 256,
            "input": {"id": "fake", "channels": 2, "latencyFrames": 256},
            "outputChannels": 2, "mainOutput": {"first": 0, "wanted": 0}},
 "playing": false, "cycle": false, "recording": false, "armed": [], "punch": {"in": false, "out": false},
 "preroll": {"enabled": false, "bars": 1}, "countIn": {"enabled": false, "bars": 2}, "monitorRoundTripFrames": 512, "click": {"enabled": false, "gainMilliDb": -12000}, "xruns": "0", "maxCallbackMicros": 0.0, "unmeasuredCallbacks": "0", "underruns": "0", "srcUnderruns": "0", "midiEventsDropped": "0",
 "midiInputs": [{"id": "fake", "name": "Fake MIDI input", "port": 0, "midiInboxDrops": "0", "midiLateEvents": "0"}],
 "load": {"average": 0.12, "peak": 0.31},
 "plugins": [],
 "agents": [{"id": "agt_3f2a9c1d0b7e6a54", "name": "mix-assistant", "transport": "mcp", "connected": true,
             "lastAction": "submit_plan", "lastActionAt": "2026-11-15T10:00:05Z"}]}
```

`device` is null when no device runs, and `deviceError {code, message}` then says why: `no_device`, `device_open_failed`, `device_lost`, `no_audio_backend` (a core-only build without `--device fake`), or a media code when the session's first graph could not be built (`media_missing`, `media_hash_mismatch`, `media_mismatch`, `unsupported_media`, `decode_failed`, `too_large`, `load_failed`). While that first graph could not be built the other methods still run: `proposal.merge` and `proposal.discard` act on the session directly, and only `audition.hear` and `audition.preview` answer `audition_unavailable`. `id` is `fake`, `<type>/<name>` or `default` (launched without `--device` and nothing selected since). The counters run from the device's start. `midiEventsDropped` (m6b-midi-graph, Protocol v0 item 41) counts the events of MIDI clips left out of a block that held more than 2048, a decimal string; a note-off is never left out while its note sounds. It covers what a MIDI input sends too. `midiInputs` (m6b-midi-input, Protocol v0 item 42) has one entry per open MIDI input, by port ([engine.midi_inputs](#enginemidi_inputs)); `midiInboxDrops` counts the events a full inbox refused and `midiLateEvents` those that came too late for their place and sounded at the start of a block, decimal strings since the input was opened. `plugins` is in [Protocol plugins v0](protocol-plugins-v0.md). `device.input` (m5b-engine-record) is null while no input is open, otherwise the input's `id`, the channels the device opened and its input latency in frames; `recording` and `armed` are the record state's ([Recording](#recording)); `punch`, `preroll` and `countIn` are the transport results' (m5b-engine-punch-count-in). `monitorRoundTripFrames` (m5b-engine-monitoring) is what a monitored input takes from the device input to the device output, in session frames, or null while no input is open ([Monitoring](#monitoring)). The device's `outputChannels` (m5c-engine-io, Protocol v0 item 46) is the number of outputs it opened (the host asks up to 32; a device opens the ones it has, and the fake device has 2, or the `--fake-outputs N` it was launched with, 1 to 32, named `Fake Out 1` to `Fake Out N`; its two inputs then loop the first two outputs back), and its `mainOutput` `{first, wanted}` the main output pair ([engine.set_main_output](#engineset_main_output)).

`agents` (m5b-engine-plan-metadata, Protocol v0 item 29) lists the MCP sessions in the order they initialized, each `{id, name, transport: "mcp", connected, lastAction, lastActionAt}`: `id` is `agt_<hex>`, never the `Mcp-Session-Id`; `name` the sanitised `clientInfo.name` (`"MCP client"` without one); `connected` is true from `initialize` until `DELETE /v0/mcp` or `limits.agentIdleMs` without a request (the next request connects it again); `lastAction` is the name of the tool last executed for it and `lastActionAt` the server's ISO time then, both null before its first tool call. Arguments are never recorded. At most `limits.agentsRetained` (32) are kept ([Protocol MCP v0](protocol-mcp-v0.md), Agents). Every change is announced by `agent.changed` ([Protocol events v1](protocol-events-v1.md)). `engine.capabilities` reports `features.agents` true when a transport port is present (the condition of `engine.status`), and `features.planMetadata: true`.

`load` (m5b-engine-load-loudness, Protocol v0 item 31) is `{average, peak}`, JSON numbers: `average` is the fraction of the device period the audio callback used over the last full window of one second of device frames (the sum of the callbacks' durations over the sum of their periods), `peak` the largest single callback's fraction in that window. Both can exceed 1 when callbacks miss their deadline. They are measured on the audio thread with the two steady-clock reads that time `xruns`, restart with the device's start, and are `0` while no device runs and before the first window is full. `engine.capabilities` reports `features.load` true when a transport port is present.

## Loudness (m5b-engine-load-loudness, Protocol v0 item 31)

| Method | Params | Result |
|---|---|---|
| `meter.reset_loudness` | `{}` | `{}` |

The engine meters the master output per ITU-R BS.1770-4 (gating as in EBU R128): momentary (400 ms), short-term (3 s) and integrated loudness in LUFS, after the master gain and before the click (architecture spec, "Master path"). The values travel on the realtime socket as the `"SLUD"` frame ([Protocol events v1](protocol-events-v1.md), "Loudness frame"). `meter.reset_loudness` restarts the integrated value; a locate or a stop does not, and the meter keeps its state across a graph swap and `engine.select_device`. It is engine state: no revision, no event, honours `expectedRevision` and the idempotency cache, and runs without a device (it is not `no_device`). Without a transport port it is `not_supported`. It is not an MCP tool ([Protocol MCP v0](protocol-mcp-v0.md)). `engine.capabilities` lists it in `methods` and reports `features.loudness` true when a transport port is present.

## Plans: title, intent and actor (m5b-engine-plan-metadata)

`plan.submit {steps, readSet?, baseRevision?, title?, intent?}` (spec, Protocol v0 item 14; [Plan v1](plan-v1.md), "Metadata"). Any other param is `invalid_params`, an `actor` too: the engine sets the plan's `actor` `{kind, name}` from the credential (`mcp` for the MCP token, `ui` for the UI token) and the client's name (`clientInfo.name`, or the auth frame's `client.name`, default `"SIANN"`).

| Case | Answer |
|---|---|
| `title` not a string, empty, over 200 UTF-8 bytes, with a control character (LF and CR included), or with a display-unsafe character ([Plan v1](plan-v1.md), "Metadata": bidi formatting, U+2028, U+2029) | `invalid_plan_metadata` |
| `intent` not a string, empty, over 2,000 UTF-8 bytes, with a control character other than tab, LF and CR, or with a display-unsafe character | `invalid_plan_metadata` |
| an `actor`, or any param not listed above | `invalid_params` |

On a refusal nothing is stored and no `plan.changed` goes out. `invalid_plan_metadata` is a new stable code. `plan.status`, `plan.list` and `plan.changed` carry `title`, `intent`, `actor` and `rejectionNote` when the plan has them.

`plan.submit` also takes `request` (m5b-engine-agent-requests, below): the id of an open agent request the plan answers. It is not part of the plan and not hashed. From the UI credential it is `invalid_params`; a closed request, or one addressed to another agent, is `request_not_open`, an unknown one `not_found`; nothing is stored then.

## Agent requests (m5b-engine-agent-requests)

A request from the user to an agent that is connected over MCP (spec, Protocol v0 item 32; human gate `agent-request-shape`, decided by the maintainer 2026-11-15). SIANN has no agent runtime: the engine holds the request until the agent takes it with the MCP tool `next_request` and answers it with `answer_request` or `submit_plan {request}` ([Protocol MCP v0](protocol-mcp-v0.md)). A request executes nothing: its text and context are data for the agent, and the only way its outcome reaches the document is a plan the user approves. Requests are engine state on the command thread: not a revision, not in the bundle or the journal, dropped when the engine restarts.

The request object:

```json
{"id": "arq_5c1e9a0b3d2f4e67", "agentId": "agt_3f2a9c1d0b7e6a54", "text": "Lower the drums",
 "context": {"selection": {"tracks": ["trk_1"], "clips": ["clp_4"]},
             "locators": {"schema": "siann.entity.locators.v1", "id": "locators", "left": "0", "right": "192000"},
             "cursor": "96000", "headRevision": "r3"},
 "state": "pending", "createdAt": "2026-11-15T10:01:00Z"}
```

`state` is `pending` or `taken` (open), or `answered`, `declined`, `cancelled` or `expired` (closed, final). `plan` (a plan hash) and `message` appear once an answer set them. `context` is stamped by the engine when it queues the request: only `selection` comes from the UI; `locators` is the head document's locators entity as `session.fetch` returns it (null when none is set), `cursor` the transport position in session frames as a decimal string (null without a transport port), `headRevision` main's head.

| Method | Credential | Params | Result |
|---|---|---|---|
| `agent.request` | UI | `{agentId, text, selection?: {tracks?: [id], clips?: [id]}}` | `{request}`, `pending` |
| `agent.cancel_request` | UI | `{request}` | `{request}`, `cancelled` |
| `agent.requests` | UI | `{}` | `{requests}`: the open ones oldest first, then the last `limits.agentRequestsClosedRetained` (16) closed ones in the order they closed |
| `agent.next_request` | MCP (`next_request`) | `{waitMs?}` | `{request}` (now `taken`) or `{request: null}` |
| `agent.answer_request` | MCP (`answer_request`) | `{request, plan}`, `{request, message}` or `{request, decline: true, message?}` | `{request}`, `answered` or `declined` |

The other credential is `scope_denied` for each (not cached). The codes:

| Case | Answer |
|---|---|
| `text` (or a `message`) empty, over 4,000 characters (Unicode code points, so at most 16,000 UTF-8 bytes; unlike a plan's title and intent, which count bytes), with a control character other than tab, LF and CR, or with a display-unsafe character (bidi formatting, U+2028, U+2029; `siann/model/display_text.hpp`) | `invalid_request_text` |
| a missing or non-string `agentId`, `text` or `request`; a selection that is not `{tracks?, clips?}`, a list over 256 ids, or an id that is not `[A-Za-z0-9_-]{1,64}`; an unknown param; `answer_request` with no form or two, `decline` other than `true`, or a plan another client submitted | `invalid_params` |
| `agentId` unknown, or the agent not connected | `agent_not_connected` |
| the agent already has `limits.agentRequestsPerAgent` (16) open requests, `pending` or `taken` | `agent_busy` (nothing is queued) |
| an unknown request id, or an unknown plan hash | `not_found` |
| cancelling or answering a closed request, or answering one addressed to another agent | `request_not_open` |

Open requests expire when their agent disconnects (`DELETE /v0/mcp`, or idle past `limits.agentIdleMs`; a later reconnect does not revive them), when the agent is forgotten (`limits.agentsRetained`), and when `session.open` or `session.create` serves another session. Every state change publishes `agent.request_changed` ([Protocol events v1](protocol-events-v1.md)). `engine.capabilities` lists the five methods, `features.agentRequests` (true when `features.agents` is) and `limits.agentRequestsPerAgent` (16), `agentRequestTextChars` (4000), `agentRequestWaitMs` (25,000 by default, at most `mcpRequestTimeout` minus 1 s) and `agentRequestsClosedRetained` (16). New stable codes: `agent_not_connected`, `agent_busy`, `invalid_request_text`, `request_not_open`.

## engine.devices

Params `{}`. Result:

```json
{"devices": [{"id": "fake", "type": "fake", "name": "fake", "isDefault": false, "current": true, "inputChannels": 2, "outputChannels": 2,
              "isDefaultInput": false, "sampleRates": [44100, 48000, 96000], "bufferSizes": [64, 128, 256, 512, 1024],
              "inputChannelNames": null, "outputChannelNames": ["Fake Out 1", "Fake Out 2"], "hasControlPanel": false,
              "separateInputOutput": false},
             {"id": "Windows Audio/Speakers", "type": "Windows Audio", "name": "Speakers", "isDefault": true, "current": false, "inputChannels": null, "outputChannels": null,
              "isDefaultInput": false, "sampleRates": null, "bufferSizes": null, "inputChannelNames": null, "outputChannelNames": null, "hasControlPanel": null,
              "separateInputOutput": true},
             {"id": "Windows Audio/Microphone", "type": "Windows Audio", "name": "Microphone", "isDefault": false, "current": false, "inputChannels": null, "outputChannels": 0,
              "isDefaultInput": true, "sampleRates": null, "bufferSizes": null, "inputChannelNames": null, "outputChannelNames": null, "hasControlPanel": null,
              "separateInputOutput": true}]}
```

`fake` is listed by every build. A `SIANN_WITH_JUCE` build adds every output device `JuceAudioDevice::listOutputDevices()` reports, as `siann-cli devices` prints them, `id` being `<type>/<name>`, the form `--device` takes. `current` marks the device the engine runs or is trying to open: the entry whose `id` was selected (or given with `--device`), or the first `isDefault` entry when the engine was launched without `--device` and nothing was selected since. At most one entry is current.

`inputChannels` and `outputChannels` (m5b-engine-record) are integers where known and null otherwise: `fake` has 2 and 2, and the device the engine has open reports the channels it opened. A `SIANN_WITH_JUCE` build lists its output devices and then the input devices that are not also output devices (`outputChannels` 0, usable only as an `inputId`); it never creates a second driver instance to count channels (ASIO allows one).

m5c-engine-device-info (Protocol v0 item 39) adds six fields; a client that does not know them ignores them. `features.deviceInfo` says they are there (true with a transport port).

| Field | Value | On |
|---|---|---|
| `isDefaultInput` | bool: its type's default input (`isDefault` is the default output, and stays false on an input-only entry) | every entry; false for `fake` |
| `sampleRates` | integers, Hz | the entry of the device the engine has open and running, otherwise null |
| `bufferSizes` | integers, frames | as `sampleRates` |
| `outputChannelNames` | strings, in device order | as `sampleRates` |
| `hasControlPanel` | bool: the driver has a control panel of its own | as `sampleRates` |
| `inputChannelNames` | strings, in device order | the entry of the open input (`inputId`, possibly the same entry), otherwise null |

The name lists hold every channel the device has, opened or not, so they can be longer than the channel counts. The details are what the one open instance said as it opened; no driver instance is created for a listing, and all five are null while no device runs. The fake device has the values above, and `["Fake In 1", "Fake In 2"]` once it is opened as its own input.

When the list changes, `engine.devices_changed` ([Protocol events v1](protocol-events-v1.md)) tells the client to list again, where `features.deviceListEvents` is true: a `SIANN_WITH_JUCE` build on Windows and macOS. On Linux and in a core-only build it is false and no event comes; list the devices again when they are shown.

m5c-engine-device-config (Protocol v0 item 44) adds `separateInputOutput` to every entry: a bool, true where the entry's type selects its input and its output separately (JUCE's `hasSeparateInputsAndOutputs`: Windows Audio, CoreAudio, ALSA), false where one driver is both (ASIO) and for `fake`. It is the type's, known without a driver instance, so it is never null. A client offers an input list beside the output list where it is true, and one combined device where it is false.

## engine.select_device

Params `{id, inputId?, sampleRate?, bufferFrames?}`. Result: `engine.status`'s `device` object, with `input`.

| Case | Answer | Afterwards |
|---|---|---|
| `id` missing or not a string | `invalid_params` | nothing changed |
| `id` not in `engine.devices` | `not_found` | the current device plays on |
| `inputId` present and not a string | `invalid_params` | nothing changed |
| `inputId` not in `engine.devices`, or an entry without inputs | `not_found` | the current device plays on |
| `inputId` of another backend type than `id` | `invalid_params` | the current device plays on |
| `sampleRate` or `bufferFrames` present and not a positive integer | `invalid_params` | nothing changed |
| the device refuses the `sampleRate` or `bufferFrames` asked | `device_open_failed` (or the device's own code) | the selection that ran before (device, input, rate and size) is opened again at once, stopped at the playhead; if nothing ran before or it no longer opens, `engine.status` shows `deviceError` and the main thread retries that earlier selection under the backoff, its count from zero; with no device object before (no device at launch), `deviceError` shows the refusal and nothing is retried until the next selection |
| the open succeeds | the new `device` | stopped at the playhead, counters from zero |
| the open fails | `device_open_failed` (or the device's own code) | the old device is closed; `engine.status` shows `deviceError`; the main thread retries the named device under the device backoff, its count from zero |
| the session's first graph could not be built | the `deviceError` code (`media_missing`, ...) | the choice is kept and opened once a commit lets the graph build; a choice with `sampleRate` or `bufferFrames` changes nothing, and the earlier selection stays |

The host stops the transport and the graph driver, closes the running device and opens the new one on the main thread, the path a reopen after `device_lost` takes. A device another application holds is `device_open_failed`; `--fake-open-failures N` makes the fake device refuse its first N opens, counted across the launch's open, the reopens and every `engine.select_device` of `fake` (each selection makes a new handle to the same held device), so the tests drive this case. `--test-device-list <file>` (m5c-ui-status-first-run; test-only, with `SIANN_SHELL_TEST=1` and `--device fake`) makes `engine.devices` list the file's JSON array of `{id, name, type, inputChannels, outputChannels, isDefault, isDefaultInput, separateInputOutput}` in place of the build's own list (an empty array is a computer with no device); every listed id opens the fake device. The main thread reads the file again when its size or write time changes, which is a device list notification: one coalesced `engine.devices_changed` follows, and `features.deviceListEvents` is true under the option.

`inputId` (m5b-engine-record) opens an input with the output: the same device (`fake` with `fake`) or, where the backend allows it, another one of the same JUCE type. Without `inputId` no input is opened, and the record methods answer `no_input`; playback is the same either way. The device reports the channels it opened (up to 32 are asked of an entry whose `inputChannels` is null), and capture, input metering and device-side SRC use those; an input that opened none, such as an output-only device named as its own `inputId`, is no input: `input` is null, its `engine.devices` entry then says `inputChannels` 0, and the record methods answer `no_input`. The host keeps the chosen input across reopens, the backoff and `session.open`. Armed tracks stay armed when the new input still covers their channels and are disarmed otherwise.

`sampleRate` and `bufferFrames` (m5c-engine-device-config, Protocol v0 item 44; `features.deviceConfig`, true with a transport port) are what to ask of the device itself: `sampleRate` is the device's rate, never the session's, asked once with no fallback (device-side SRC bridges it to the session rate, as for a device that opened at its own rate). On JUCE's "Windows Audio" type (WASAPI shared), which converts rates itself, an explicit `sampleRate` is not asked: the device opens at the OS mix rate. `bufferFrames` is the size of each device callback, one of its `bufferSizes`. Omitted, the open is item 22's: the session rate (with the backend's fallback to the device's own) and 256 frames (`EngineHostOptions::bufferFrames`; the engine has no launch option for it). A device that opens at another value than asked (a driver that rounds the size) has succeeded, and the result says what it opened with. The values are kept with the selection across reopens, the backoff and `session.open`; a selection without them goes back to the defaults. The fake device (`--device fake`) refuses a rate or a size its `sampleRates` and `bufferSizes` do not list, and reports one opened buffer as its input and its output latency. Recording alignment (`recordOffsetFrames`, the MIDI record offset) and `monitorRoundTripFrames` follow the size the device opened at. A change while recording ends the takes as any device change does (`endedBy` `stop`, committed), also when the device refuses it.

## engine.open_control_panel

m5c-engine-device-config, Protocol v0 item 44. Params `{}` (ignored). Result `{"opened": true}`, answered at once: the engine shows the running device's own control panel (an ASIO driver's) from its main thread right after, where a modal panel may wait for the user; the audio callback runs on meanwhile.

| Case | Answer | Afterwards |
|---|---|---|
| the running device has a control panel (`hasControlPanel` true) | `{"opened": true}` | the panel is shown |
| a build that shows no panel (core-only, macOS, Linux), whatever device runs, no transport port, or a running device that has none | `not_supported` | nothing changed |
| no device runs, in a build that shows panels | `no_device` (or the `deviceError` code) | nothing changed |
| a `render.bounce` job runs (m6c-bounce) | `bounce_active` | nothing changed; a panel asked for before the bounce is shown once the device runs again |

`features.deviceControlPanel` is true where panels can be shown: a `SIANN_WITH_JUCE` build on Windows. When the panel changes what the device runs at (the driver asks for a restart, or restarts itself), the engine reopens the same selection at the driver's own size and rate (the panel's changes win over a rate the selection chose), which become the selected ones, stopped at the playhead (a recording ends as for any device change), and sends `engine.devices_changed` ([Protocol events v1](protocol-events-v1.md)) once, whatever `features.deviceListEvents` says; `engine.status` then reports the new size and rate. A driver that restarts itself is silenced until the engine has reopened it, so the graph never runs at a size it does not know. No MCP tool opens a panel ([Protocol MCP v0](protocol-mcp-v0.md)).

## engine.set_main_output

m5c-engine-io, Protocol v0 item 46 (UX review E7). Params `{first}`, an integer from 0 to 255. Result `{"mainOutput": {"first": 2, "wanted": 2}}`.

The main output is the pair of device outputs `first, first + 1` the master plays on. The graph still renders two channels; the graph driver writes them to the pair and silence to every other output the device opened, and the click and the count-in follow the pair. `wanted` is the pair asked for (0 by default), kept across `engine.select_device`, a reopen after `device_lost`, the backoff and `session.open`, and never in the document, the bundle or the journal. The pair that plays, `first`, is `wanted` when `wanted + 1` is below `device.outputChannels`, otherwise 0 (the first two): `first != wanted` reports the fallback. A fallback that starts or ends as a device (re)opens sends one `engine.devices_changed` ([Protocol events v1](protocol-events-v1.md)) in any build, whether or not `features.deviceListEvents` is true, and what changed is `mainOutput` and `outputChannels` of `engine.status`; the method itself sends no event. A change while the device runs fades the old pair out and the new one in, so it never clicks. `engine.status` and `engine.select_device` carry the same `mainOutput`.

| Case | Answer |
|---|---|
| `first` missing, not an integer, negative, above 255, or another param | `invalid_params` (the wanted pair stays as it was) |
| no device runs | `no_device` |
| a transport port that does not serve it, or none | `not_supported` |

255 is the engine's limit on a first channel (the graph driver's `kMaxOutputFirst`), far above the 32 outputs the host asks of a device: a `first` from 32 to 255 is accepted and always falls back. The server compares the number with the limit before it converts it, the host and the driver check it again, and no check adds to `first`.

It is engine state: no revision, no event, honours `expectedRevision` and the idempotency cache. `engine.capabilities` reports `features.mainOutput` true when the transport port serves it. No MCP tool sets it ([Protocol MCP v0](protocol-mcp-v0.md)).

## engine.test_tone

m5c-engine-io, Protocol v0 item 46 (UX review E6). Params `{first, channels}`: `first` an integer from 0 to 255, `channels` 1 or 2, optional and 2 when left out. Result `{"first": 2, "channels": 2, "durationMs": 1000}`: the tone plays on `channels` outputs from `first`, `durationMs` is its length.

With `channels` 2 the tone is on the pair `first, first + 1`; with `channels` 1 it is on the output `first` alone, which is how one channel of an unlinked pair, or the last output of a device with an odd count, is tested (a Test button per output row, mono rows included). A 440 Hz sine at -20 dBFS peak on each of its channels, 1000 ms long at the device rate with a linear fade of 10 ms at each end (the engine's constants `kTestToneHz`, `kTestToneDbfs`, `kTestToneMs`, `kTestToneFadeMs`). The graph driver adds it to the device output after the master and device-side SRC, so it never passes the graph, a meter, the capture bank, a recorder, a write pass or the offline renderer: nothing of it is in a take or a render. A second request while a tone sounds fades that one out and starts again on the new channels; a recording that starts while a tone sounds stops the tone, whose fade-out (at most 10 ms) overlaps the first frames of the take at the device output: the take's signal path never carries it, and only a microphone or a loopback cable at the device output can bring that tail into a take.

| Case | Answer |
|---|---|
| `first` missing, not an integer, negative, above 255, or another param | `invalid_params` |
| `channels` given and not 1 or 2 | `invalid_params` |
| the device did not open the channels (`first + channels` above `device.outputChannels`) | `invalid_params` |
| no device runs | `no_device` |
| a recording runs or its takes are being committed | `invalid_state` (the record methods' code) |
| a transport port that does not serve it, or none | `not_supported` |

Engine state: no revision, no event. `engine.capabilities` reports `features.testTone` with `features.mainOutput`; `channels` came with the method, so `features.testTone` covers it. No MCP tool plays it ([Protocol MCP v0](protocol-mcp-v0.md)).

## engine.input_meters

m5c-engine-io, Protocol v0 item 46 (UX review E5). Params `{enabled}`, a boolean; another param is `invalid_params`. Result `{"enabled": true, "channels": 2}`.

Meters every channel of the open input without arming a track. The server counts the connections that asked: the meters run while one has asked, and a connection's close counts as `enabled: false`. `channels` is the number of `device_input:<n>` entities the legend carries after the request: the open input's channels while the meters run, 0 once the last asker left or without an open input (the request is still accepted). While they run, `meters.legend` carries `device_input:<n>` (`n` 0-based, the index into the input's `inputChannelNames`) after the `input:<trackId>` entries, one mono entry each, published again with the same epoch ([Protocol events v1](protocol-events-v1.md), Meters); the peak is the loudest since the previous frame and the RMS the newest device block's. An armed track's own meter is unchanged by it. A device change or `session.open` keeps the askers, and the legend follows the new input's channel count. It needs no running device. Without a transport port that serves it the method is `not_supported`. Engine state: no revision, no event. `engine.capabilities` reports `features.inputMeters` with `features.mainOutput`. No MCP tool meters the inputs ([Protocol MCP v0](protocol-mcp-v0.md)).

## engine.midi_inputs

m6b-midi-input, Protocol v0 item 42 (architecture spec, "MIDI", MIDI input). Params `{}` (ignored). Result:

```json
{"inputs": [{"id": "fake", "name": "Fake MIDI input", "open": true, "port": 0}]}
```

Every MIDI input of the system, open or not. `port` is null while the input is closed; open, it is what `Track.midiInput.port` names (`track.set_midi_input`). With `--midi-device fake` the list is the one fake input above, which plays nothing unless the test-only launch option `--test-midi-script <file>` (m6b-midi-record; with `SIANN_SHELL_TEST=1`) gives it a JSON list of `{nanos, bytes}` to play from its open (other tests that deliver events build the engine host in process); with `system`, the default, it is the platform's, empty in a core-only build. `engine.capabilities` reports `features.midiInput` true with a transport port; without one both methods are `not_supported`. No event announces a change of the list: list the inputs again when they are shown.

## engine.select_midi_inputs

Params `{ids}`. Makes `ids` the open inputs, the first on port 0, the second on port 1 and so on, and closes every other one; an empty list closes all. Result: as `engine.midi_inputs`.

| Case | Answer | Afterwards |
|---|---|---|
| `ids` missing, not an array of distinct strings, or with more than 8 | `invalid_params` | nothing changed |
| an id that is not in `engine.midi_inputs` | `not_found` | nothing changed |
| an input that does not open (another application may hold it) | `device_open_failed` | nothing changed |

An input that stays open loses no event, also on a new port. The selection is engine state: no revision and no event, kept over `session.open` and `engine.select_device`, gone with the engine process. It needs no audio device.

An instrument track with a `midiInput` and a `monitor` other than `off` plays what arrives on its port, on its channel (0: all), through its first slot, together with its clips: always with `monitor` `input`; with `auto` while the track is armed and the transport stopped, or while it records. For an instrument track "while it records" is from `transport.record {enabled: true}` to the recording's end: through a count-in, a pre-roll, the run up to a punch-in and the record position itself, so a chord held as record is pressed gets no note-off there and a key struck before the record position sounds (it is heard, not recorded: the take keeps what lies from the record position on, as below). An audio track's auto monitoring still switches at the frames of its capture window. Each event sounds one block after it arrived, at its own sample. When an input is closed or lost, the notes held from it end; after an overflow those of the channels that lost an event do. A lost input leaves its port empty, the others keep theirs; once it is back, select it again.

## Recording

m5b-engine-record, Protocol v0 item 28 (architecture spec, "Recording"). The methods go through `ServerOptions::recordPort`; without one they are `not_supported`. All run on the command thread, honour `expectedRevision` and the idempotency cache, and are listed in `engine.capabilities`' `methods`, which also lists `track.set_input` in `commands` and reports `features.recording` (true with a record port).

A track's input is document data, set with the command `track.set_input {trackId, input: {port, channels} | null}` through `command.execute`, a plan or MCP `execute`: `port` is the first device input channel (0-based), `channels` 1 or 2. The entity's JSON has `input` only while it is set.

| Method | Params | Result |
|---|---|---|
| `record.arm` | `{trackId, armed: bool}` | the record state `{recording, committing, armed, loop, takes}` |
| `transport.record` | `{enabled: bool}` | `{playing, position, cycle, click, recording, armed}` |
| `record.recover_take` | `{takeId, accept: bool, trackId?}` | accepted `{jobId, kind: "record.recover_take", state}`, the job's `result` `{revision, takeId}`; rejected `{takeId, trashed: true}` |

Errors:

| Code | When |
|---|---|
| `invalid_params` | a missing or mistyped param |
| `no_device` | `record.arm` with `armed: true` or `transport.record` with `enabled: true` while no device runs |
| `no_input` | arming an audio track or recording an armed audio track with no input open; arming a track without `input`, or whose `port + channels` exceeds the open input's channels; arming an instrument track without `midiInput`, or whose port holds no open MIDI input (m6b-midi-record) |
| `not_found` | `record.arm` for a track main does not hold; `record.recover_take` with a `trackId` main does not hold |
| `nothing_armed` | `transport.record {enabled: true}` with no armed track |
| `invalid_state` | arming or disarming while recording; a 17th armed audio track or a 17th armed instrument track; `transport.record {enabled: true}` while the last recording is `committing`; recovering a take being recorded or committed; rejecting a take whose accept job is queued or running |
| `take_not_found` | `record.recover_take` for a take that is not pending, committed or trashed, or accepted after it was rejected |
| `take_has_no_audio` | `record.recover_take {accept: true}` for a take without a complete frame: at once when it has no audio at all, as the job's `error` when the file holds no frame |
| `track_recording` | while recording, and while `committing`, any request that would make a new head of main that removes a track being recorded or changes its `input` (set, cleared or re-routed), or an instrument track's `midiInput`: `command.execute`, `plan.apply`, `proposal.merge`, `plan.rollback`, `session.undo`, `session.redo`, MCP `execute` and the other tools over them. Nothing is committed; end the recording first |

- Arming is engine state, never a revision. Disarming a track that is not armed changes nothing. `session.open` clears the armed set; every new head of main prunes it (a removed track, an input cleared or no longer covered by the open input, an undo that removed it). The prune happens before any record method reads the set, so a `transport.record` that follows a `track.remove` or `track.set_input` in the same batch of requests sees the new head, and `armed` in the results never lists a track the head no longer arms.
- `transport.record {enabled: true}` begins one take per armed track at the playhead and starts the transport; while recording it changes nothing. `{enabled: false}` ends the recording and playback continues; its takes with audio then commit as one revision (a `media.add` and a `clip.place` per take, or per pass in a loop recording, below; a take with no frame moves to `trash/`); with nothing recording it changes nothing. `transport.stop` ends a recording the same way and stops. `transport.locate` ends it the same way (`endedBy` `stop`), then locates, and playback continues from the new position: a take is one contiguous run at one position, so nothing after a jump goes into it. A device that stops and a write failure (a continuation take that cannot begin is one) end it too, from the engine's tick: every take the write failure cut short has `endedBy` `disk`, not only the one that failed. A ring overflow ends only that track's take (`endedBy` `overflow`): the recording goes on and the track records on in a new take, so one track can have several takes in one recording, each committed at its own position with silence between (m6b-overflow-continue). After 8 such continuation takes on one track in one recording that track captures nothing more; the others record on, and when no track captures any more the recording ends. The reply to the request that ends a recording does not wait for the revision, which is announced by `session.changed`; `session.undo` removes the clips and the media references and deletes no file.
- Between a recording's end and its revision the record state says `committing: true` (m6b-commit-off-thread): a worker repairs and hashes each take's file and writes its peak pyramid, and the command thread then moves the files into `media/` and commits. Every other request is answered meanwhile and edits commit; `transport.record {enabled: true}` is `invalid_state`, the tracks of the recording stay guarded (`track_recording`), and arming is free. The takes are not in `pendingTakes` then. When the preparation or the commit fails (a full disk, say) all the takes become pending and `committing` turns false without a revision. An engine that stops or dies while `committing` leaves them pending too. `session.open` and `session.create` wait for the worker and commit into the old session first.
- Takes are recorded at the session rate into `media/recording/<takeId>.wav` with the manifest `<takeId>.json` (`siann.take_manifest.v1`); a committed take's media is `med_<takeId>` and its clip `clp_<takeId>` (a loop recording's clips are below). The media entity carries a `name`, `<track name>_<NN>` ("Vox_01", "Vox_02", as Cubase names a recorded event): the name of the track the take's clips go on when it commits, each `/` and `\` replaced by `-`, cut to 230 bytes at a whole character so that the name fits a media name's 255, and `NN` one more than the highest number of that name among the document's media, two digits and more past 99 (`Audio_<NN>` for a track without a name). It is an ordinary media name: `media.rename` changes it, and a `track.rename` afterwards does not.
- While recording, and until the recording's commit, the tracks being recorded keep existing and keep the input their takes began with: a new head of main that would remove one or change its `input` is refused with `track_recording`, whichever method makes it (commands, plans, merges, rollbacks, undo, redo). Every other change goes through, a track being recorded can be renamed, mixed or have clips edited. A proposal branch is not main and may remove it; merging that branch while recording is refused.
- If a track being recorded is gone anyway when the recording ends or commits (no known path allows it), the other takes still commit as one revision and that track's take stays pending with its `trackId`, for `record.recover_take`.
- `record.recover_take` works on a pending take (one in `media/recording/` that is neither being recorded nor committed, typically left by a crash): accepted, it is committed in the same revision shape; rejected, its files move to `trash/` before the answer. An accept is a job, as `media.import` is (m6b-commit-off-thread): the reply comes at once, the jobs worker prepares the take, the command thread commits it, and `job.status` says `done` with `result` `{revision, takeId}`; poll it, the revision also reaches subscribers as `session.changed`. `invalid_state`, `take_not_found`, `take_has_no_audio` and `not_found` are answered at once where they are known; what is found later (the named track went while the job ran, a file that cannot be read) is the job's `error`, and the take stays pending. `session.open`, `session.create` and the engine's stop end the job `failed` with `cancelled`; the take stays pending. Accepted with `trackId`, its clip goes on that track of main's head (`not_found` when there is none). Accepted without `trackId`, it goes on its own track, or, when its own track is gone, on a new track `trk_<takeId>` (named after the take, with its channels, added last) in the same revision. Both are idempotent: an accept repeated answers the same job while it is queued or running and once it is done (a repeated `trackId` is not compared), a done job with the committing revision for a take committed before, and a new job after a failed one; a reject repeated answers `{takeId, trashed: true}` again.
- Loop recording (m6b-loop-takes, `features.loopRecording`): a recording that starts with cycle on, locators set, its record position before `right` and no punch-out applying repeats `[left, right)`, fixed for that recording; a later change of the cycle flag or the locators applies once it ends. Each track still has one take file. At the commit it becomes one clip per pass, all on `med_<takeId>`: `clp_<takeId>` for the take's first pass, from where the take starts to `right`, and `clp_<takeId>_<n>` for its n-th, at `left`, `sourceStart` the frames before it, as long as the range (the last one may be shorter). Pass n of the recording is on lane n - 1 (255 at most). On each track the last pass that reached `right`, or the only one, is heard; every other clip is `muted`. That is decided over the takes that commit together: two takes of one track recovered one at a time each keep a heard pass. All tracks are one revision and one undo. Punch in, pre-roll and count-in apply before the first pass only. The manifest carries `loop {left, right, pass}` (two decimal strings and the pass the take starts in), so `record.recover_take` cuts a recovered take the same way; a take that goes on after an overflow has its own `pass` and counts its clip ids from 1.
- MIDI takes (m6b-midi-record, `features.midiRecording`): an instrument track is armed on its `midiInput`, with no audio input needed; `transport.record` needs an open audio input only when an audio track is armed. Each armed instrument track records one MIDI take beside the audio takes, ended by every end of the recording and committed in its one revision. Its events are placed by the latency of what the performer hears (the monitored path and the device output) and the constant delay of MIDI input (one callback), turned into ticks, and it keeps those whose position lies between the record position R and the recording's end (a punch-out's frame). With audio and MIDI takes together, a punch-out ends the recording once every take's window has passed, so each kind keeps what lies before `right`. The take is `media/recording/<takeId>.midi` ([MIDI take v1](midi-take-v1.md)) with the manifest `<takeId>.json` (`kind: "midi"`, `channels` 0), both durable before any event; every 500 ms the writer appends the events and a position record and flushes the file. At the commit it becomes a `midi_clip.place` from `tick(R)` to the tick of its end, events relative to it: a note sounding at the end gets a note-off there, a note-off whose note-on fell before the start is dropped, more than 65,536 events make consecutive clips. The first clip is `mclp_<takeId>`, a loop recording's later passes `mclp_<takeId>_<n>` (one per pass, also an empty one, on lane n - 1, the heard pass unmuted as for audio), a part after 65,536 events adds `_p<k>`. A take with no event commits nothing. A MIDI take has no media entity: once its revision is journaled its files move to `trash/`, and undo deletes no file. A full outbox (8192 events) drops events and counts them in the take's `overflows`; the take goes on. An armed instrument track whose port closes or is lost stays armed and records nothing more, while stopped too (the record state lists it, and `transport.record` starts its take, which commits nothing without an event), until an input opens on its port again. After a kill a MIDI take is pending, and `record.recover_take` commits what its last flushed position record covers.
- With cycle on, any other recording (no locators, a record position at or past `right`, or punch out applying) records straight through the right locator (the wrap is suspended while capturing).

The record state:

```json
{"recording": true, "committing": false, "armed": ["trk_1"], "loop": {"left": "96000", "right": "288000"},
 "takes": [{"takeId": "take_3f2a...", "trackId": "trk_1", "kind": "audio", "startFrame": "96000", "durableFrames": "240000", "pass": 2}]}
```

After an overflow the ended take and its continuation are listed together, in the order they began, and `recording` stays true:

```json
{"recording": true, "committing": false, "armed": ["trk_1"], "loop": null,
 "takes": [{"takeId": "take_3f2a...", "trackId": "trk_1", "kind": "audio", "startFrame": "96000", "durableFrames": "240128", "pass": 1,
            "endedBy": "overflow", "overflows": "12"},
           {"takeId": "take_9c41...", "trackId": "trk_1", "kind": "audio", "startFrame": "339200", "durableFrames": "48000", "pass": 1}]}
```

`loop` is the range a loop recording repeats while it runs, null otherwise and once it ended. `pass`, a number from 1, is the pass the playhead is in, so it rises after a wrap (by more than one when the range is shorter than the engine's tick); once the take ended it is the pass of its last frame. It is 1 in any other recording.

`committing` is true from the end of a recording until its takes are one revision (above); `transport.*` results and `engine.status` do not carry it. `takes` are the takes of the current recording, or of the last one once it ended. Each take that has ended also has `endedBy` (`stop`, `overflow`, `disk` or `device`) and `overflows` (a decimal string): an overflowed take while the recording still runs, every take once it ended. `kind` is `audio` or `midi` (m6b-midi-record). `startFrame` is the timeline frame the take lands on (its first captured frame's position minus the record offset), null until that frame; `durableFrames` counts the frames a completed flush to stable storage covers (the writer checkpoints every 500 ms; the flush runs on a thread of its own, so a slow disk delays this number, not the capture); for a MIDI take it is the timeline frames its last flushed position record covers. `record.changed` carries the same object whenever it changes ([Protocol events v1](protocol-events-v1.md)); `session.sync` and the auth reply list the pending takes as `pendingTakes`.

MCP: `record_arm` and `record` wrap `record.arm` and `transport.record` in the trusted scope ([Protocol MCP v0](protocol-mcp-v0.md)); `record.recover_take` has no tool: accepting or trashing a take is the user's decision about files on their disk (Protocol MCP v0, "Methods without a tool"). `transport.stop` and `transport.locate` end a running recording, so while one runs an MCP request with the propose scope for either (`stop`, `locate`) is `scope_denied` and reaches no port; stopped, they run as before. The UI's token and a trusted MCP credential are not limited.

## Monitoring

m5b-engine-monitoring, Protocol v0 item 33 (architecture spec, "Recording" and "Latency model"). A track's monitoring mode is document data, set with the command `track.set_monitor {trackId, monitor: "off" | "auto" | "input"}` through `command.execute`, a plan or MCP `execute` (no tool of its own). The entity's JSON has `monitor` only while it is not `off`. Another value, a missing or an extra field is `invalid_params`; an unknown track `not_found`. Recording does not guard it: the mode of a track being recorded can change.

- `input` passes the track's input (`Track.input`, through the open input) through the track's strip, its inserts, fader and meter, to its output (the master or a bus) and its sends, whether the transport plays or not. `auto` passes it while the transport is stopped on an armed track and while the track records, and plays the track's clips otherwise. `off` never passes it. A track without an input, or whose input the open input does not cover, monitors silence.
- Monitored input takes the low-latency path: it skips the delay that lines the track up with latent inserts on other tracks at the input its output or a send feeds (the master or a bus). A bus's own output carries other tracks and keeps its compensation, so a track monitored through a bus hears the bus chain's later compensation. Switching back to the clips never plays the monitored input a second time: the compensated path is silent for its length, then the clips fade in. `engine.status`' `monitorRoundTripFrames` is the device's input and output latencies, through device-side SRC the output SRC latency and the FIFO that carries the resampled input to the graph's blocks, and the largest monitored path's latency (the track's inserts, the buses after it and the master path), in session frames.
- A mode change goes through the same graph transition as any structural change (the output ducks and rises around the swap); arming and recording switch `auto` on the audio thread, with a short crossfade and no new graph.
- While the transport is stopped and a track monitors, the graph runs: the realtime channel's frames carry the meters, so the monitored track's meter reads its input.
- `engine.capabilities` lists `track.set_monitor` in `commands` and reports `features.monitoring` (true with a record port whose engine records input).

## session.open in siann-engine

`session.open {path}` (item 16) opens the bundle as a new `Session`, taking its lock, then rebinds the engine host to it: a new `PlaybackEngine` on the same device object (never recreated, only closed so that the new driver opens it again at the new session's rate, as at launch), a new `Auditioner` behind the same `AuditionPort`, and a new meter publisher, which sends a new `meters.legend`. Instances `plugin.instantiate` made that no `plugin.insert` committed are dropped. The cycle flag becomes the new bundle's (from its checkpoint, false when absent); the click state is kept. Then the old `Session` is destroyed, which releases its lock. The result is `{sessionId, revision, documentHash}`; the next `session.sync` carries them. Errors: `not_found` (no directory at `path`), `session_locked` (another live process holds the bundle, or this engine serves it already), any other `SessionError` code the open throws (`not_a_bundle`, ...); on every error the old session stays served.

## session.create

`session.create {path, name?}` (item 27, m5b-engine-project-media) creates an empty bundle and serves it. It goes through `ServerOptions::createSession(path, name, sampleRate)`; `siann-engine` creates the `Session` (taking the new bundle's lock), rebinds the engine host exactly as `session.open` does, then destroys the old `Session`, which releases the old bundle's lock. Without the callback the method is `not_supported`.

| Field | Rule |
|---|---|
| `path` | UTF-8, absolute, must not exist. A relative path or a UNC path (`\\server\share\x`, `\\?\UNC\server\share\x`) is `invalid_params`; an existing file, directory (empty or not) or bundle is `already_exists`; a missing parent directory is `not_found`. Nothing is created on any refusal. |
| `name` | optional string; `root.name`. Default: the path's stem (`Song` for `.../Song.siann`). A name given with a control or display-unsafe character ("Names" below) is `invalid_name` and nothing is created; the stem is stripped of them instead (`Untitled` when nothing is left). |

The session's sample rate is the rate the output device runs at (`engine.status` `device.sampleRate`), 48000 when no device runs or the server has no transport port. Queued and running `media.import` jobs are cancelled first (they end `failed` with `cancelled`). The result is `{sessionId, revision, documentHash}` (revision `r1`); subscribed connections receive `session.opened`, requests naming the old `sessionId` get `session_mismatch`, as after `session.open`.

## media.import

`media.import {path, clientImportId}` (architecture spec, "Commands and jobs", Jobs v0, import) queues a job and answers `{jobId, kind: "media.import", state: "queued"}`.

| Field | Rule |
|---|---|
| `path` | UTF-8, absolute, not UNC (`invalid_params` otherwise, and no job). A WAV (PCM 8 to 32 bit, float 32 or 64 bit, RIFF or RF64) or FLAC file. |
| `clientImportId` | string, 1 to 128 bytes, chosen by the client (`invalid_params` when missing or not a string). A repeated value for the served session answers the first job's `{jobId, kind, state}` and starts nothing. |

The worker decodes the file, converts it to the session rate when it differs (32-bit float WAV), writes `media/<sha256>.<ext>` and its peak pyramid `peaks/<sha256>.peaks` ([Protocol peaks v0](protocol-peaks-v0.md)), then the command thread commits `media.add` with a server-chosen `mediaId` (`med_<n>`, above every `med_<n>` in the history) and `name` (the file's base name without its control and display-unsafe characters, "Names" below, at most 255 UTF-8 bytes; `audio` when nothing is left) as one revision, published as `session.changed`. The job is `done` only after that commit.

`job.status {jobId}` for an import:

| State | Fields |
|---|---|
| `queued` | `{jobId, kind: "media.import", state}` |
| `running` | adds `progress: {framesDone, framesTotal}`, decimal strings counting source frames |
| `done` | `result: {mediaId, revision, contentHash, name, frames, sampleRate, channels, converted, existing?, originalHash?}`; `frames` a decimal string; `originalHash` (the source file's `sha256:`) when `converted` |
| `failed` | `error: {code, message}` |

Content the head document already holds (same `contentHash`) ends `done` with the existing entity's `mediaId`, `existing: true`, `revision` the head, and no new revision. Failure codes: `not_found` (no file at `path`), `unsupported_media`, `decode_failed` (truncated or damaged, a WAV data chunk shorter than its header says included), `too_large`, `io_error` (writing the bundle failed), `cancelled` (`session.open`, `session.create` or the server stopping), or the `CommandError` code of a refused `media.add`. A failed or cancelled import commits nothing and removes the files it created; files the bundle held before are kept.

`engine.capabilities` reports `features.mediaImport: {formats: ["wav", "flac"]}`, lists `session.create` and `media.import` in `methods` and `media.rename` in `commands`. MCP: `create_session` and `import_media`, trusted scope only ([Protocol MCP v0](protocol-mcp-v0.md)).

## Names

Every name the document stores, `root.name`, a track's, a bus's, a media's, a plugin slot's and a marker's `name`, is well-formed UTF-8 without a control character (U+0000 to U+001F, U+007F to U+009F) and without a display-unsafe character: the bidi formatting characters U+061C, U+200E, U+200F, U+202A to U+202E and U+2066 to U+2069, and U+2028 and U+2029 (the set [Plan v1](plan-v1.md), "Metadata", refuses in plan titles; architecture spec, "siann-model", names). An RLO or an isolate in a track name could otherwise make a plan step read as other text.

| Where | Answer |
|---|---|
| `track.add`, `track.rename`, `bus.add`, `bus.rename`, `media.add`, `media.rename`, `marker.add`, `marker.rename`, `session.rename` `name`; `plugin.insert` `descriptor.name` (through `command.execute`, a plan or MCP `execute`) | `invalid_name`; nothing is applied, and in a transaction or plan the error carries the step |
| `session.create` `name` | `invalid_name`; nothing is created |
| a name the engine derives: `media.import` (the file name), `session.create` without `name` (the folder name), `plugin.instantiate` (the name the plugin reports) | stripped of those characters, never refused |
| a bundle whose checkpoint or journal holds such a name | `session.open` fails with `invalid_document` (`invalid_name: ...`); the document is not repaired, since stripping would change the hashes the journal is checked against |

`invalid_name` is a new stable code. A media name's length (1 to 255 bytes) stays `invalid_params`. The Studio UI also isolates each name it interpolates into a sentence (U+2068 FSI ... U+2069 PDI).

## The bundle lock

`<bundle>/lock` holds `{"pid": <n>, "startedAt": "<ISO 8601 UTC>"}` while a `Session` is open on the bundle. `Session::create` and `Session::open` create it exclusively (`O_CREAT | O_EXCL`, `CREATE_NEW`) and the `Session`'s destructor removes it, so a second `Session` on the bundle, in any process, throws `SessionError` `session_locked`. A lock file that is empty, unparseable, or names a pid that is not a live process is taken over: removed, and the exclusive create tried once more. Consequences:

- `siann-engine --session <bundle>` on a bundle another engine serves exits 1 with `{ok: false, error: {code: "session_locked", ...}}` as the last stderr line and nothing on stdout (item 17).
- `siann-cli info`, `verify` and every other command that opens a bundle answer `session_locked` while an engine serves it.
- A crashed engine leaves the file; the next open takes it over because its pid is dead.

### Buses and sends (m5b-engine-buses-sends, UR-10)

Buses and sends are document data, changed with commands through `command.execute`, a plan or MCP `execute`; no method or port is dedicated to them. The entities (architecture spec, "siann-model", M5b bus and send) are `{schema: "siann.entity.bus.v1", id, name, channels: 2, gainMilliDb, pan, mute, solo, inserts?, output?}` (ref `bus:<id>`) and `{schema: "siann.entity.send.v1", id, trackId, busId, levelMilliDb, pre, enabled}` (ref `send:<id>`); the root gains `busOrder` and a track `sends` and `output`, all omitted while empty, so the document format is `siann.session_document.v3` and every earlier bundle reads unchanged.

| Command | Params | Declares |
|---|---|---|
| `bus.add` | `{busId, name, index?}` | `root`, the bus |
| `bus.remove` | `{busId}` | `root`, the bus, its sends and slots, the tracks losing a send, the tracks and buses rerouted to the master |
| `bus.rename`, `bus.set_gain`, `bus.set_pan`, `bus.set_mute`, `bus.set_solo` | `{busId, name \| gainMilliDb \| pan \| mute \| solo}` | the bus |
| `bus.set_output` | `{busId, output: {busId} \| null}` | the bus |
| `send.add` | `{sendId, trackId, busId, levelMilliDb?, pre?, enabled?, index?}` | the send, its track |
| `send.remove` | `{sendId}` | the send, its track |
| `send.set_level`, `send.set_pre`, `send.set_enabled` | `{sendId, levelMilliDb \| pre \| enabled}` | the send |
| `track.set_output` | `{trackId, output: {busId} \| null}` | the track |

An unknown track, bus or send is `not_found`, a used id `already_exists`, another field `invalid_params`, a gain or level out of range `invalid_gain` and a pan `invalid_pan`. A `bus.set_output` that would make a bus reach itself, directly or through a chain of buses, is `routing_cycle` and changes nothing. `plugin.insert` and `plugin.instantiate` take exactly one of `trackId` or `busId` ([Protocol plugins v0](protocol-plugins-v0.md)).

`command.list {}` answers `{commands, cascades}`: `commands` is the sorted string array of `command::commandNames()`, as before, and `cascades` maps a command to the sorted entity types it may remove or change besides its target, `{"bus.remove": ["automation_lane", "bus", "group", "plugin_slot", "root", "send", "track"], "send.remove": ["automation_lane"], "track.remove": ["automation_lane", "clip", "group", "midi_clip", "plugin_slot", "root", "send"], "vca.remove": ["group"]}` (`automation_lane` and the `send.remove` row from m6a-lanes, `midi_clip` from m6b-midi-model, `group` and the `vca.remove` row from m6c-groups-vca); a command without cascades is absent. `engine.capabilities` lists the fourteen commands in `commands` and reports `features.buses: true` and `features.sends: true`.

A bus meters under the key `bus:<id>` ([Protocol events v1](protocol-events-v1.md), `meters.legend`). Bus gain and send level are gesture targets ([Protocol gestures v0](protocol-gestures-v0.md)).

### Markers (m5b-engine-markers, UI redesign E-8)

Position markers and cycle markers are document data, changed with commands through `command.execute`, a plan or MCP `execute`; no method or port is dedicated to them. The entity (architecture spec, "siann-model", M5b marker) is `{schema: "siann.entity.marker.v1", id, number, name, position, length?}`, ref `marker:<id>`: `number` an integer `1..9999`, `name` 0 to 255 UTF-8 bytes (always present, may be empty) that holds what any stored name may ("Names" above), `position` audio-domain frames as a decimal string with `0 <= position <= 2^42`, and `length`, present only on a cycle marker, a decimal string with `1 <= length` and `position + length <= 2^42`. Numbers are unique per kind: a position marker 1 and a cycle marker 1 coexist. The document's `markers` table is omitted while empty, so the document format is `siann.session_document.v4` and every earlier bundle reads unchanged.

| Command | Params | Declares |
|---|---|---|
| `marker.add` | `{markerId, position, length?, name?, number?}` | the marker |
| `marker.move` | `{markerId, position, length?}` | the marker |
| `marker.rename` | `{markerId, name}` | the marker |
| `marker.remove` | `{markerId}` | the marker |

`marker.add` without `name` names the marker `""`; without `number` it takes the lowest free number `>= 1` of its kind (position or cycle) in the document it is applied to. `marker.move` keeps the number and the name; `length` resizes a cycle marker and is `invalid_params` on a position marker (a marker never changes its kind). A used id is `already_exists`, an unknown one `not_found`, a taken number `marker_number_taken`, a position, length or number out of range or a name longer than 255 bytes `invalid_marker`, a name with a control or display-unsafe character `invalid_name`, any other field or a value of the wrong type `invalid_params`. Each command is one revision declaring exactly `{marker:<id>}`, so it never makes a rename, tempo or track plan stale; a plan whose `marker.add` left the number out is `plan_stale` on that marker (`modified`) when main took the number it previewed, since apply would add it with another number ([Plan v1](plan-v1.md), "Lifecycle errors"); a marker revision during playback recompiles nothing. `engine.capabilities` lists the four commands in `commands` (and `command.list` in `commands`; no marker command has cascades) and reports `features.markers: true`.

### Automation lanes (m6a-lanes)

Automation lanes are document data, changed with commands through `command.execute`, a plan or MCP `execute`; no method or port is dedicated to them. The entity (architecture spec, "siann-model", M6a `automation_lane`) is `{schema: "siann.entity.automation_lane.v1", id, target: {ref, param}, read?, points: [{position, value}]}`, ref `automation_lane:<id>`. `target` is one of `{ref: "track:<id>", param: "gain" | "pan"}`, `{ref: "bus:<id>", param: "gain" | "pan"}`, `{ref: "send:<id>", param: "level"}`, `{ref: "master:master", param: "gain"}` or, since m6a-precision, `{ref: "plugin_slot:<id>", param: "<the instance's parameter id>"}` (a slot on a track or a bus; `param` 1 to 256 bytes, the id `plugin.set_parameter` takes). Each point's `position` is audio-domain frames as a decimal string with `0 <= position <= 2^42`, strictly increasing in the lane; its `value` is an integer in the target's unit: milli-dB from -144000 to 24000, or -2147483648 for minus infinity, for `gain` and `level`; -10000 to 10000 for `pan`; 0 to 1000000 for a plugin parameter (the normalized value in millionths, interpolated linearly). A lane holds at most 65,536 points, and may hold none. `read` is omitted while true. One lane per target. The document's `automationLanes` table is sorted by id and omitted while empty, so the document format became `siann.session_document.v5` and every earlier bundle reads unchanged.

| Command | Params | Declares |
|---|---|---|
| `automation.add_lane` | `{laneId, target: {ref, param}, points?, read?}` | the lane |
| `automation.remove_lane` | `{laneId}` | the lane |
| `automation.set_points` | `{laneId, points}` (replaces the whole list) | the lane |
| `automation.set_read` | `{laneId, read}` | the lane |
| `automation.write_pass` | `{laneId, target: {ref, param}, start, end, points, mode, trim?}` (m6a-write-passes) | the lane it writes or creates |

A used lane id is `already_exists`; a target entity that does not exist (track, bus or send) `not_found`; a second lane on a target `lane_target_taken`; a slot that does not exist `not_found`; a `param` the target kind does not have (an empty or over-long one on a slot), or a target of another kind, `invalid_params` (a document holding such a lane fails validation with `invalid_lane_target`); a position out of range or not after the previous one, or a value out of the target's range, `invalid_lane_points`; more than 65,536 points `too_many_points`; an unknown lane `not_found`; a missing, mistyped or extra field `invalid_params`. Each command is one revision declaring exactly `{automation_lane:<id>}`. `track.remove`, `bus.remove`, `send.remove` and `plugin.remove` remove the lanes on what they remove (a removed track's and bus's sends and plugin slots included) in the same revision and declare them as cascades: `command.list` lists `automation_lane` in the cascades of the four.

Evaluation (architecture spec, "Automation", Lanes and evaluation): a frame `t` between points `(p0, v0)` and `(p1, v1)` (`p0 < t <= p1`) takes `v0 + (v1 - v0) * (t - p0) / (p1 - p0)`, the first value before the first point and the last after the last; gain and level interpolate in dB (in amplitude on a segment with an end at minus infinity), pan in pan units through the fader's pan law; mute and solo-silence still silence. A node behind latency evaluates at the timeline position of the audio it processes, so a point lands on the same sample whatever the delay compensation. A lane with `read` false or no points leaves the entity's static value, bit for bit. While a lane reads a parameter, a gesture or a committed value for it is not heard. A lane revision during playback recompiles the graph and ducks the output like a clip edit. Offline and realtime renders agree. `engine.capabilities` lists the four commands in `commands` and reports `features.automationLanes: true`. A lane on a plugin parameter reaches the plugin as parameter events, sample-accurately or block-accurately by format ([Protocol plugins v0](protocol-plugins-v0.md), Automation precision); a lane whose `param` the loaded instance does not list, or on a missing plugin, evaluates nothing.

`automation.write_pass` (m6a-write-passes; architecture spec, "siann-model", M6a `automation.write_pass`) replaces one range of a lane with the points of a write pass. `start` and `end` are audio-domain frames as decimal strings with `0 <= start <= end <= 2^42`; `points` are in the lane's format, at least one, strictly increasing, each inside `[start, end]`; `mode` is `write`, `touch` or `latch` and `trim` a boolean omitted while false and true only with `touch` or `latch` (both record what the pass was and change nothing). When `laneId` names no lane the command creates it on `target` under `automation.add_lane`'s rules; a lane with that id on another target is `already_exists`. The old points in `[start, end]` are replaced; guard points at `start - 1` and `end + 1` hold the old curve's value there (rounded halves away from zero, an amplitude of 0 as minus infinity; the static value for an absent or empty lane), skipped at 0, at 2^42 and where an old point sits. `read` becomes true; the static value is untouched. A bad range or point is `invalid_lane_points`, more than 65,536 points after the merge `too_many_points`. One revision declaring exactly the lane; undoable; a plan step with a preview. The arm methods and passes that commit it are in [Protocol automation v0](protocol-automation-v0.md).

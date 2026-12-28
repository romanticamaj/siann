# SIANN Protocol Events v1

Date: 2026-11-04

Status: Implemented in `native/libs/protocol` (m3-events-sync)

## Purpose

Protocol v0 (architecture spec, "siann-protocol") defines the request envelope,
the token handshake and the stable error codes. This document adds what a client
needs to keep a live read model of the session: the event stream with sequence
numbers, gap detection with `session.sync`, on-demand `session.fetch`, the binary
meter channel, and the build's source location (AGPL section 13, ADR-0017).

All JSON is the in-house strict JSON, serialized as RFC 8785 (JCS) canonical
text. 64-bit integers (`seq`, epochs, sample positions) are decimal strings, like
the journal's `seq`, because JSON numbers lose precision above 2^53.

## Handshake additions

The first text frame on the command socket is still `{type: "auth", token}`.
Three additions:

- `events: true` in the auth frame subscribes the connection to the event stream.
  Without it the connection gets responses only, exactly as in v0.
- `client: {name}` (m5b-engine-plan-metadata) names the UI client: the `actor`
  of every plan the connection submits is `{kind: "ui", name}`
  ([Plan v1](plan-v1.md), "Metadata"), the name sanitised (control and
  display-unsafe characters removed, spaces trimmed, at most 64 UTF-8 bytes). Without it, or with a
  `client` that is not an object or a `name` that is not a string, the name is
  `"SIANN"`; a malformed `client` never fails the authentication.
- The reply carries the stream position and the build:

```json
{
  "type": "auth", "ok": true,
  "sessionId": "ses_...", "revision": "r12", "documentHash": "sha256:...",
  "seq": "41",
  "meters": {"epoch": "3", "entities": ["master", "track:trk_1"]},
  "pendingTakes": [],
  "about": {
    "name": "siann-engine", "version": "0.1.0",
    "source": {"url": "https://github.com/romanticamaj/siann", "commit": "<40 hex>", "dirty": false},
    "license": "GPL-2.0-or-later"
  }
}
```

`seq` is the sequence number of the last event published before the connection
subscribed; every event this connection receives has a larger `seq`. A client
that reconnects with a `lastSeq` smaller than `seq` missed events and syncs.

`meters` is the newest `meters.legend` payload published at or before `seq`
(`null` before the engine published a graph with meters). It is in every auth
reply, with or without `events: true`, because a client that opens the realtime
channel needs it to decode frames; a newer legend arrives as a `meters.legend`
event with a larger `seq`.

`pendingTakes` (m5b-engine-record) lists the takes in the bundle's
`media/recording/` that are not being recorded, at the same `seq`:
`[{takeId, trackId, kind, channels, sampleRate, startFrame, endedBy?, overflows?}]`,
`kind` `audio` or `midi` (m6b-midi-record; a MIDI take's `channels` is 0),
`startFrame` a decimal string or null (the take never captured a frame). A client
offers `record.recover_take` for each ([Protocol engine v0](protocol-engine-v0.md),
Recording).

## Event envelope

```json
{"schema": "siann.event.v1", "seq": "42", "sessionId": "ses_...", "revision": "r13", "type": "session.changed", ...payload}
```

- `seq`: one counter per session and server process, shared by every event type,
  starting at `"1"`, increasing by one per published event. It is not the journal
  `seq`.
- `revision`: the head revision id when the event was published.
- Payload fields sit next to the envelope fields and never reuse their names.

### Delivery and gaps

Events go to each subscribed connection through a bounded outbox
(`events.outboxCapacity`, default 1024). The outbox is flushed into the socket
while the socket's buffered amount is at most `events.highWaterBytes` (default
1 MiB). A full outbox drops the new event for that connection and counts it; the
server never blocks and keeps no replay buffer. The client sees the hole as a
`seq` gap:

1. Track `lastSeq`. Ignore events with `seq <= lastSeq`.
2. An event with `seq > lastSeq + 1` is a gap: call `session.sync` (all chunks),
   replace the read model, set `lastSeq` to the sync's `seq`, and continue with
   the next event.

### `session.changed`

Published after every commit, undo and redo, once the revision is durable and
published (never from the journal's pre-publish hook).

```json
{
  "type": "session.changed", "revision": "r13",
  "parents": ["r12"], "cause": "command", "actor": "protocol", "time": "2026-11-04T00:00:00Z",
  "documentHash": "sha256:...",
  "changedIds": [{"ref": "track:trk_1", "change": "added"}, {"ref": "root:root", "change": "modified"}]
}
```

`changedIds` is the revision's diff against its parent, sorted by entity type and
id; `change` is `added`, `removed` or `modified`. A client fetches the added and
modified entities with `session.fetch` at the event's `revision` (so later commits
do not leak into the step) and drops the removed ones. When that revision is no
longer kept (`revision_unavailable`), the client syncs instead.

### Client read model (m5-read-model)

The renderer's read model (`app/src/renderer/model/`) follows these rules, and
any other client that keeps a live model should too. On `session.changed` with
`seq = lastSeq + 1` the client fetches the added and modified entities with
`session.fetch` at the event's `revision`, drops the removed ones and the ones
fetched `missing: true`, recomputes the document hash from its entity hashes
and compares it with the event's `documentHash`. It replaces its model with a
full `session.sync` instead of applying the step when:

- the recomputed `documentHash` differs from the event's (a divergent model is
  never trusted);
- an event leaves a gap (`seq > lastSeq + 1`);
- the fetch answers `revision_unavailable`;
- a `session.opened` event arrives (the sync names the new `sessionId`);
- it reconnects and the auth reply's `seq` is newer than `lastSeq`, or names
  another `sessionId` (an engine restart).

Events that arrive while a sync runs are buffered; those with `seq` at most the
sync's `seq` are dropped and the rest applied in order.

Every envelope names the current `sessionId`. An event newer than `lastSeq`
whose `sessionId` differs from the one the client names (its `session.opened`
was dropped in a gap) makes the client adopt that id first, so the sync it
starts names the new session. A request answered `session_mismatch` is never
resent with the same id: unless the client has adopted another id since, or a
buffered event names one, it re-authenticates, since the auth reply names the
current session, and syncs on the new connection.

The server answers a request while its pump runs and sends the pump's events at
its end, so that `session_mismatch` can reach the client before the
`session.opened` it follows from, and re-authenticating closes the socket the
event is on. Two rules keep the client in step (the session client, 2026-12-27;
no server change):

- An auth reply that follows such a `session_mismatch` and names another
  `sessionId` than the one the client held stands for the lost
  `session.opened`: the client counts the session epoch it would have counted
  for the event, in the same step as it adopts the id. Any other reconnect is
  no epoch.
- A `session.create` or `session.open` still unanswered at that moment may be
  the request that switched the session, with its answer on the closed socket.
  The client does not fail it at once: on the new connection it sends the same
  `requestId` again with the `sessionId` the auth reply named and
  `expectedRevision: "r0"`, which is no session's head (revision ids start at
  `r1`). The idempotency cache answers a duplicate before the revision check
  and is dropped with each session (Protocol v0 item 5), so the answer is the
  original one while the server still serves the session that request opened,
  and `revision_mismatch` with nothing executed otherwise. The client resolves
  the request only with an ok answer whose `sessionId` is the one the auth
  reply named; a `revision_mismatch`, or an answer naming another session,
  fails it as `disconnected`, and any other error is the request's own. No
  other request is carried over: one that named the old session is never
  applied to the new one.

### `meters.legend`

Published when the engine publishes a graph with meters:

```json
{"type": "meters.legend", "epoch": "3", "entities": ["master", "track:trk_1"]}
```

With buses (m5b-engine-buses-sends) each bus meters under `bus:<id>`. The graph's
keys are listed in byte order, so buses come first, and the input meters of
armed tracks (`input:<trackId>`) follow them; a client finds a meter by its key:

```json
{"type": "meters.legend", "epoch": "4", "entities": ["bus:b1", "master", "track:trk_1"]}
```

`entities[i]` is the entity behind `entityIndex == i` in meter frames of that
`epoch`. The engine keeps the newest legend as part of the stream position, so a
client never depends on having been connected when it was published: the auth
reply and `session.sync` carry it as `meters`. A client keeps the legend of the
auth reply, replaces it with each `meters.legend` event and with the `meters` of
a sync. Frames of an epoch whose legend the client does not hold are ignored
(between a graph publication and the event, the publisher may already send
frames of the new epoch).

With m5b-engine-record the entities after the graph's are `input:<trackId>`, one
per armed track: the input meter of that track's device channels, measured whether
the transport plays or not. Its peak in a frame is the loudest of every block since
the previous frame and its RMS the newest block's: the device delivers several
blocks per publisher tick, and a transient shorter than a tick (a count-in click
lasts 10 ms) would otherwise fall between two frames. When the armed set changes the legend is published
again with the same `epoch` and the graph's entities at the same indexes, so a
frame decoded with the previous legend reads the same values.

With m5c-engine-io (Protocol v0 item 46) the entities after the `input:<trackId>`
ones are `device_input:<n>`, one per channel of the open input while a client asked
for them with `engine.input_meters` ([Protocol engine v0](protocol-engine-v0.md)):
mono, `n` 0-based, the peak the loudest since the previous frame and the RMS the
newest block's, measured whether the transport plays or not and whether a track is
armed or not. When they start, stop or the input's channel count changes the legend
is published again with the same `epoch`, and the entities before them keep their
indexes.

### `proposal.changed` (m3-mcp)

Published after a commit onto a proposal branch through the protocol
(`plan.propose`), once the revision is durable:

```json
{"type": "proposal.changed", "branch": "p1", "revision": "r7", "changedIds": [{"ref": "track:trk_2", "change": "added"}]}
```

Here the payload's `revision` is the branch revision; it replaces the envelope's
head revision, because main's head did not move. `changedIds` is the branch
revision's diff against its parent, as in `session.changed`.

### `proposal.closed` (m3-mcp)

Published when a branch is merged (`merged: true`, `revision` the branch-merge
revision on main, preceded by its `session.changed`) or discarded (`merged: false`,
no `revision`):

```json
{"type": "proposal.closed", "branch": "p1", "merged": true, "revision": "r8"}
```

### `gesture.ended` (m5-mixer)

Published once for every fader gesture that closes (`protocol-gestures-v0.md`),
after the `session.changed` of its commit:

```json
{"type": "gesture.ended", "target": {"ref": "track:trk_1", "param": "gain"},
 "reason": "ended", "startValue": -6000, "value": -3500, "committed": "r9"}
```

`reason` is `ended`, `cancelled`, `lease_expired` or `disconnected`; `committed` is
the revision the gesture committed, or `null` (it never moved, was cancelled, or
its commit was refused). The envelope's `revision` stays the head at publication.

With a write pass open on the target (m6a-write-passes), `gesture.end` commits
nothing and the event's `committed` is `null`; the pass's commit is announced by
`session.changed` and then `automation.pass_ended`.

### `automation.armed` (m6a-write-passes)

Published to every subscribed connection after a request or a pump that changed
the automation arm state (`protocol-automation-v0.md`): an `automation.arm`, or a
revision that removed an armed target's entity.

```json
{"type": "automation.armed", "armed": [{"target": {"ref": "track:trk_1", "param": "gain"}, "mode": "touch", "trim": false}]}
```

`armed` is the whole arm state, sorted by `ref`, then `param`; `[]` when nothing is
armed (also after `session.open`).

### `automation.pass_ended` (m6a-write-passes)

Published once per write pass that ended, after the `session.changed` (or
`proposal.changed`, for a pass on the auditioned proposal) of its commit:

```json
{"type": "automation.pass_ended", "target": {"ref": "track:trk_1", "param": "gain"},
 "laneId": "lane_c624c9b21a17cba9", "mode": "touch", "trim": false, "committed": "r12",
 "captured": 182, "thinned": 171}
```

`committed` is the `automation.write_pass` revision (the envelope keeps its own
`revision`, the head), or `null` with `error: {code,
message}` when the pass was not committed (`too_many_points`, `not_found`,
`internal_error`). `captured` and
`thinned` are counts of values (`protocol-automation-v0.md`, Events).

### `plan.changed` (m5-plan-review)

Published once per plan lifecycle transition (spec, Protocol v0 item 25), after the
response and after any `session.changed` of the same request:

```json
{"type": "plan.changed", "plan": "sha256:...", "state": "rejected",
 "title": "Lower the drums", "intent": "The drums mask the vocal.",
 "actor": {"kind": "mcp", "name": "mix-assistant"}, "rejectionNote": "Too much; try -3 dB"}
```

Since m5b-engine-plan-metadata the payload is `{plan, state, proposalBranch?,
title?, intent?, actor?, rejectionNote?}`, the metadata and the note taken from
the stored plan ([Plan v1](plan-v1.md)): the submitting agent and every client
see a rejection's note, or a partial approval's "partially approved as
sha256:..." on the original, without another request, and a sub-plan's event
carries its parent's title, intent and actor. Each is absent when the plan has
none. `approvedAt` and the other lifecycle fields stay in `plan.status`.

`state` is the plan's state after the request (`validated`, `approved`,
`rejected`, `applied`, `rolled_back`); `proposalBranch` is present while the plan
is proposed. Transitions: `plan.submit` of a new plan (`validated`), `plan.approve`
(`approved`), a partial approval (the original `rejected`, then the sub-plan
`approved`, or `validated` when its approval was `plan_stale`), `plan.reject`
(`rejected`), `plan.apply` (`applied`), `plan.rollback` (`rolled_back`),
`plan.propose` (`approved` with `proposalBranch`), `proposal.merge` of a proposed
plan's branch (`applied`, no `proposalBranch`) and `proposal.discard` of it
(`approved`, no `proposalBranch`). Several plans changed by one request are
published in submission order. A request that leaves every plan as it was
publishes none. A client that sees an unknown `plan` reads it with `plan.status`.

### `audition.changed` (m5-plan-review)

Published when the side heard after a request differs from the side heard before
it (`audition.hear`, `proposal.merge` or `proposal.discard` of the heard branch,
the MCP `audition` tool, `audition.preview` and the MCP `audition_plan` tool,
`audition.take` and the MCP `audition_take` tool, a request that ends a plan
preview or a take audition, `session.open`, `session.create`), whoever sent the
request:

```json
{"type": "audition.changed", "heard": "p1"}
```

`heard` is `"main"` or the branch id, as `session.inspect` reports it. Hearing the
side already heard publishes nothing; an engine without an audition port never
publishes it.

While a plan preview is heard (m5c-engine-audition-ticked, `audition.preview` in
[Protocol core v0](protocol-core-v0.md)) `heard` is `"preview"` with the plan and
the ticked steps; a preview of other steps or of another plan is a change:

```json
{"type": "audition.changed", "heard": "preview", "plan": "sha256:...", "steps": [0, 2]}
```

While a take is heard (take audition, `audition.take` in
[Protocol core v0](protocol-core-v0.md)) `heard` is `"take"` with the track and
the lane; another take is a change, the take already heard is none:

```json
{"type": "audition.changed", "heard": "take", "trackId": "trk_vocal", "lane": 1}
```

It ends on any commit on main: the request that commits publishes
`{"heard": "main"}` after its `session.changed`. A take audition that ends
outside a request (its connection or MCP session ended, or the engine host
committed a recording or an import) publishes it in that pump, as a preview does.

A preview that ends outside a request, because the UI connection or the MCP
session that started it ended, or because a commit the engine host made (a
recording, an import) left its plan stale, publishes `{"heard": "main"}` in that
pump. A preview
is not a plan state: it publishes no `plan.changed`.

### `transport.changed` (m5-ui-engine-loop-click)

Published to every subscribed connection when the cycle flag, the click state or
(m5b-engine-punch-count-in) the punch, pre-roll or count-in state actually changes,
whoever asked (`transport.set_cycle`, `transport.set_click`, `transport.set_punch`,
`transport.set_preroll`, `transport.set_count_in`, the MCP `set_cycle`, `set_click`,
`set_punch`, `set_preroll` and `set_count_in` tools, or a `session.open` that takes
another bundle's cycle and punch flags). It carries all five fields, once per
request that changed any of them:

```json
{"type": "transport.changed", "cycle": true, "click": {"enabled": false, "gainMilliDb": -12000},
 "punch": {"in": true, "out": false}, "preroll": {"enabled": false, "bars": 1},
 "countIn": {"enabled": true, "bars": 2}}
```

Setting the value already set publishes nothing. Neither change is a revision, so
no `session.changed` accompanies it; a change of the locators is a revision and is
announced by `session.changed` with `changedIds [{ref: "locators:locators", change}]`.
The master gain is document data too (m5b-engine-master): a `master.set_gain`
revision, from `command.execute`, a plan or a master gesture's end, is announced by
`session.changed`, `added` on the first set away from 0 dB, `modified` on a change,
`removed` when it is set back to 0 dB; a `master.set_mute` revision and a slot inserted on
or removed from the master (m6c-engine-master-channel) are announced the same way, the
entity `removed` once it is back at 0 dB, unmuted and without inserts:

```json
{"type": "session.changed", "revision": "r14", "parents": ["r13"], "cause": "command", "actor": "protocol",
 "time": "2026-11-15T00:00:00Z", "documentHash": "sha256:...",
 "changedIds": [{"ref": "master:master", "change": "added"}]}
```

Markers are document entities too (m5b-engine-markers): each `marker.add`,
`marker.move`, `marker.rename` or `marker.remove` revision is announced by
`session.changed` with `changedIds [{ref: "marker:<id>", change}]`, `added`,
`modified` or `removed`.

Automation lanes likewise (m6a-lanes): each `automation.*` revision, and a
`track.remove`, `bus.remove` or `send.remove` that removes lanes, lists them in
`changedIds` as `{ref: "automation_lane:<id>", change}`. MIDI clips too
(m6b-midi-model): each `midi_clip.*` revision, and a `track.remove` of an
instrument track with clips, lists them as `{ref: "midi_clip:<id>", change}`.
VCAs and groups too (m6c-groups-vca): `vca:<id>` and `group:<id>`. A VCA
command lists the VCA (and, for `vca.remove`, the groups it leaves) and never a
member channel; `group.adjust_gain`, `group.set_mute` and `group.set_solo` list
every member and not the group; a `track.remove` or `bus.remove` of a member
lists its group as `modified`.

### `record.changed` (m5b-engine-record)

Published to every subscribed connection whenever the record state changes:
arming or disarming, the start of a recording, a take's first frame, each advance
of a take's `durableFrames`, a new pass of a loop recording (m6b-loop-takes: the
`pass` of every take still running rises, by more than one when several wraps fall
between two ticks of the engine), the end of a take (an overflow ends one take and begins
another on the same track), the end of the recording and its commit.

```json
{"type": "record.changed", "recording": false, "committing": true, "armed": ["trk_1"], "loop": null,
 "takes": [{"takeId": "take_3f2a...", "trackId": "trk_1", "kind": "audio", "startFrame": "96000", "durableFrames": "480000",
            "pass": 1, "endedBy": "overflow", "overflows": "12"}]}
```

In the third pass of a loop recording:

```json
{"type": "record.changed", "recording": true, "committing": false, "armed": ["trk_1"],
 "loop": {"left": "96000", "right": "288000"},
 "takes": [{"takeId": "take_3f2a...", "trackId": "trk_1", "kind": "audio", "startFrame": "96000", "durableFrames": "408000",
            "pass": 3}]}
```

The payload is the record state of [Protocol engine v0](protocol-engine-v0.md),
Recording. `endedBy` and `overflows` are present on each take that has ended. A track
can have several takes in one recording (m6b-overflow-continue): after a ring
overflow the ended take carries `endedBy` `overflow` while `recording` stays true, and
the take that goes on is listed after it without `endedBy`:

```json
{"type": "record.changed", "recording": true, "committing": false, "armed": ["trk_1"], "loop": null,
 "takes": [{"takeId": "take_3f2a...", "trackId": "trk_1", "kind": "audio", "startFrame": "96000", "durableFrames": "240128",
            "pass": 1, "endedBy": "overflow", "overflows": "12"},
           {"takeId": "take_9c41...", "trackId": "trk_1", "kind": "audio", "startFrame": null, "durableFrames": "0", "pass": 1}]}
```

An early end (`overflow`, `disk`, `device`) is never silent. `committing`
(m6b-commit-off-thread) is true from the recording's end until its takes are one
revision: the commit's `session.changed` comes first, then the `record.changed` whose
`committing` is false. Without a `session.changed` before it, the takes did not commit
and are pending (`session.sync` lists them). A short recording may go from `recording`
true straight to both false.

### `engine.devices_changed` (m5c-engine-device-info)

Published to every subscribed connection when the system reported that audio
devices came, went or changed (spec, Protocol v0 item 39):

```json
{"type": "engine.devices_changed"}
```

There is no payload: the client calls `engine.devices` again
([Protocol engine v0](protocol-engine-v0.md)), as it does after a gap in `seq`. A
burst of notifications is one event, sent once 250 ms pass without another, at
most 1 s after the first. The listing may turn out the same. On macOS a change of
the default device alone is not reported. The event comes only where
`engine.capabilities` has `features.deviceListEvents` true (a `SIANN_WITH_JUCE`
build on Windows and macOS), with two exceptions, each one event in any build.
After a driver's control panel changed what the running device runs at (or the
driver restarted itself) and the engine reopened it (m5c-engine-device-config,
Protocol v0 item 44), so a client lists the device's new buffer size and rate. And
when a device (re)opens and the main output's fallback starts or ends
(m5c-engine-io, Protocol v0 item 46): the wanted pair is one the newly opened
device lacks, or the pair that fell back is there again. What changed is then in
`engine.status`, the device's `mainOutput` and `outputChannels`
([Protocol engine v0](protocol-engine-v0.md), engine.set_main_output), not
necessarily in the listing, so a client reads `engine.status` as well as
`engine.devices` on this event. It is never a revision: the read model only advances
`lastSeq`.

### `agent.changed` (m5b-engine-plan-metadata)

An MCP client (an agent, spec Protocol v0 item 29) connected, disconnected,
reconnected or acted:

```json
{"type": "agent.changed",
 "agent": {"id": "agt_3f2a9c1d0b7e6a54", "name": "mix-assistant", "transport": "mcp",
           "connected": true, "lastAction": "submit_plan", "lastActionAt": "2026-11-15T10:00:05Z"}}
```

`agent` is the entry `engine.status` lists in `agents`
([Protocol engine v0](protocol-engine-v0.md)). `id` is `agt_<hex>`, stable for
the session, and never its `Mcp-Session-Id`. Published when an agent
initializes (`connected: true`), when its session ends with `DELETE /v0/mcp` or
it sent no request for `limits.agentIdleMs` (`connected: false`; the agent stays
listed), when a request arrives after that idle spell (`connected: true` again),
and after every tool call the engine executed for it: `lastAction` is the tool's
name and `lastActionAt` the server's ISO time; a tool's arguments never appear.
The server compares the agents once per pump, after the requests, so the event
follows the tool call's response and its `plan.changed`. The read model ignores
it (it advances `lastSeq` only).

### `agent.request_changed` (m5b-engine-agent-requests)

A request from the user to an agent (spec, Protocol v0 item 32) was queued, taken,
answered, declined, cancelled or expired:

```json
{"type": "agent.request_changed",
 "request": {"id": "arq_5c1e9a0b3d2f4e67", "agentId": "agt_3f2a9c1d0b7e6a54", "text": "Lower the drums",
             "context": {"selection": {"tracks": ["trk_1"], "clips": []},
                         "locators": null, "cursor": "96000", "headRevision": "r3"},
             "state": "answered", "plan": "sha256:...", "createdAt": "2026-11-15T10:01:00Z"}}
```

`request` is the object `agent.request` and `agent.requests` return
([Protocol engine v0](protocol-engine-v0.md), "Agent requests"); `plan` and
`message` appear once an answer set them. Published on every state change, to
every subscribed connection, after the response and the `plan.changed` of the
request that changed it and before the pump's `agent.changed`; an expiry (its
agent disconnected or was forgotten, or `session.open`/`session.create` served
another session) goes out in the pump that noticed it. A request is engine state,
never a revision: the read model ignores the event (it advances `lastSeq` only).

### `session.opened` (m3-mcp)

Published when `session.open` switched the server to another bundle:

```json
{"type": "session.opened", "sessionId": "ses_...", "revision": "r3", "documentHash": "sha256:..."}
```

The envelope already carries the new `sessionId`; `seq` keeps counting across the
switch, so a subscriber sees no gap. Every later request names the new
`sessionId` (the old one is `session_mismatch`), and the client replaces its read
model with a `session.sync` of the new session.

## Methods

### `session.sync`

Params `{cursor?: string}`. Without a cursor the server pins the head document
and revision for this connection and answers the first chunk; with the `next`
cursor of the previous chunk it answers the following chunk from the pinned
document, so every chunk of one sync reports the same revision even when commits
happen in between.

```json
{
  "revision": "r13", "seq": "42", "documentHash": "sha256:...", "entities": 32,
  "meters": {"epoch": "3", "entities": ["master", "track:trk_1"]},
  "pendingTakes": [],
  "chunk": {"root": {...}, "media": [...], "tracks": [...], "clips": [...], "pluginSlots": [...]},
  "next": "sync_1:4"
}
```

- Entities are listed root, media, tracks, clips, plugin slots, locators, master, buses, sends, markers,
  automation lanes, MIDI clips, each
  table in id order, which is the order of `Document::toJson()`. A chunk holds at
  most `syncChunkEntities` entities (server option, default 500); `entities` is the
  total. `pluginSlots` is present only in a chunk that holds slots (M4, see
  `protocol-plugins-v0.md`), so a document without plugins syncs as in M3.
  `locators` (m5-ui-engine-loop-click) is a single object, not an array, present
  only in the chunk that holds it (a document without locators syncs as before);
  its ref is `locators:locators`. `master` (m5b-engine-master) is the same: a
  single object listed after `locators`, present only in the chunk that holds it
  and only while the master gain is not 0 dB, the master is muted or it has inserts
  (m6c-engine-master-channel: `mute` and `inserts`, [Protocol engine v0](protocol-engine-v0.md));
  its ref is `master:master`. `buses`
  and `sends` (m5b-engine-buses-sends) are tables listed after the master, each
  present only in a chunk that holds rows; their refs are `bus:<id>` and
  `send:<id>`. `markers` (m5b-engine-markers) is a table listed after `sends`,
  present only in a chunk that holds markers; its ref is `marker:<id>`.
  `automationLanes` (m6a-lanes) is a table listed after `markers`, present only
  in a chunk that holds lanes; its ref is `automation_lane:<id>`. `midiClips`
  (m6b-midi-model) is a table listed after `automationLanes`, present only in a
  chunk that holds MIDI clips; its ref is `midi_clip:<id>`. `vcas` and then
  `groups` (m6c-groups-vca) are tables listed after `midiClips`, each present
  only in a chunk that holds rows; their refs are `vca:<id>` and `group:<id>`.
- Entity JSON is the hashed form, so a client recomputes entity and document
  hashes from the chunks. Concatenating the chunks gives
  `{schemaVersion: "siann.session_document.v7", root, media, tracks, clips,
  pluginSlots?, locators?, master?, buses?, sends?, markers?, automationLanes?,
  midiClips?, vcas?, groups?}`.
- `next` is `null` on the last chunk. A cursor that does not belong to the
  connection's current sync (stale, forged, or after a newer sync started) is
  `sync_cursor_invalid`; a cursor that is not a string is `invalid_params`.
- `seq` is the last published event's `seq` at the time the sync was pinned, and
  `meters` the meter legend at that `seq` (as in the auth reply), so a sync after a
  gap also restores a `meters.legend` event the gap swallowed.
- `pendingTakes` (m5b-engine-record) is the list of pending takes at that `seq`,
  as in the auth reply.

### `session.fetch`

Params `{refs: ["<type>:<id>", ...], revision?: "rN"}` (`refs` non-empty; `type`
is `root`, `media`, `track`, `clip` or `plugin_slot`, the last as
`plugin_slot:<id>`; the root is `root:root`, and the singletons `locators:locators`
and `master:master`, m5b-engine-master; `bus:<id>`, `send:<id>` and `marker:<id>`,
m5b-engine-buses-sends and m5b-engine-markers; `automation_lane:<id>`, m6a-lanes; `midi_clip:<id>`, m6b-midi-model; `vca:<id>` and `group:<id>`, m6c-groups-vca).
Result at
`revision`, or at the head without it:

```json
{"revision": "r13", "documentHash": "sha256:...",
 "entities": [{"ref": "track:trk_1", "entity": {...}}, {"ref": "clip:clp_9", "missing": true}]}
```

A ref that is not of that form, or a `revision` that is not a string, is
`invalid_params`. A revision the history does not hold is `revision_unavailable`
(M1 keeps every revision; later history pruning may not).

### `session.undo`, `session.redo`

Params `{}`. Result `{revision: {...}}` as for `command.execute`. Both publish
`session.changed`. Errors `nothing_to_undo` and `nothing_to_redo` pass through.

### `engine.about`

Params `{}`. Result: the `about` object of the handshake reply.

### `plan.list`

Params `{}`. Result `{plans: [...]}`: every plan of the session in submission
order (a partial approval's sub-plan after the plans before it), each entry the
object `plan.status` returns for that plan (the plan with its lifecycle fields,
`stale` as `[{ref, change}]`, `proposalBranch` while proposed). Read only; it
honours `expectedRevision` (`revision_mismatch` when main's head differs). No
other error. Wire example: [plan-v1.md](plan-v1.md), "Protocol methods". MCP tool
`list_plans` (propose).

### `plan.preview`

Params `{plan: "sha256:..."}`. Result `{revision, documentHash, stale, entities}`:
what `plan.apply` would produce now, the plan's steps prepared at main's head and
never committed. `revision` and `documentHash` name the head, `stale` is as
`plan.status` reports it, and `entities` is the union of the writeSet refs and the
refs that differ between the head and the prepared document, sorted by
`(type, id)`, each `{ref, before, after}` (`null` where the entity is absent). Any
state previews, always against the head; the plan's state never changes. Errors:
`not_found` (no such plan), `invalid_params` (no `plan`), the error of a step that
fails at the head (`already_exists`, `not_found`, `invalid_gain`, ...) with its
`step` index as `command.execute` reports it, and `revision_mismatch` for an
`expectedRevision` that is not main's head. Wire example: [plan-v1.md](plan-v1.md),
"Protocol methods". MCP tool `preview_plan` (propose).

## Build and source (ADR-0017, point 4)

`native/cmake/SiannBuildInfo.cmake` writes a header at build time (not configure
time) from `git rev-parse HEAD` and `git status --porcelain` of the source tree;
the header is rewritten only when its content changes. Cache variables override
it for builds from a tarball: `SIANN_SOURCE_COMMIT` (40 hex characters) and
`SIANN_SOURCE_URL` (default `https://github.com/romanticamaj/siann`). Without git
and without an override the commit is 40 zeros. `license` is `AGPL-3.0-or-later`
when the build includes JUCE (`SIANN_WITH_JUCE`) and `GPL-2.0-or-later` otherwise.

## Realtime channel

Meters and the playhead travel on a separate WebSocket, path `/v1/realtime`, so
they have their own send buffer and never queue behind commands or events.

- The client authenticates with the same first text frame `{type: "auth", token}`.
  There is no text reply: on success, binary frames start to arrive. A wrong token,
  a frame before authentication that is not an auth frame, or any text frame after
  it closes the socket with 1008. The server sends only binary frames on this
  socket and never sends binary frames on the command socket.
- The engine's publisher ticks at a fixed rate and sends one frame per tick with
  the newest reading of every metered entity (latest wins; nothing is queued;
  an armed track's input meter carries the loudest peak since the previous frame,
  see `meters.legend`).
  When the socket's buffered amount is above `realtime.congestionBytes` (default
  64 KiB), the frame is dropped for that connection and counted; the next tick
  sends newer values, never an old frame.

### Frame layout (little-endian)

| Offset | Size | Field |
|---|---|---|
| 0 | 4 | magic `"SMTR"` |
| 4 | 1 | u8 version, `1` |
| 5 | 8 | u64 epoch (the graph's, see `meters.legend`) |
| 13 | 8 | i64 engineTimestampMicros (engine steady clock; the UI interpolates) |
| 21 | 8 | i64 playheadSamples (the transport's position; without a transport, the newest meter block's) |
| 29 | 1 | u8 playing (0 or 1; the transport's) |
| 30 | 2 | u16 entryCount |
| 32 | ... | entries |

With a transport the engine sends a frame on every tick once the legend exists, with
entryCount 0 until the first meter reading, so a locate shows while stopped.

Each entry: u16 entityIndex, u8 channels (the engine meters at most 2 today), then `channels` f32 peak
values, then `channels` f32 RMS values (linear gain). An entry is
`3 + 8 * channels` bytes. A frame whose length differs from the sum is malformed.
`fixtures/protocol/meter-frames.json` holds byte-exact frames generated from this
table by `scripts/generate-protocol-fixtures.js`, independent of the C++ encoder.

### Loudness frame (m5b-engine-load-loudness, Protocol v0 item 31)

A second frame kind on the same socket carries the master's loudness
([Protocol engine v0](protocol-engine-v0.md), "Loudness"). On every publisher tick
that sends a meter frame, the loudness frame follows it with the same timestamp. A
client tells the two apart by the magic; a decoder that knows only `"SMTR"`
rejects it as malformed and ignores it, so the meter frame is unchanged.

| Offset | Size | Field |
|---|---|---|
| 0 | 4 | magic `"SLUD"` |
| 4 | 1 | u8 version, `1` |
| 5 | 8 | i64 engineTimestampMicros (the meter frame's) |
| 13 | 4 | f32 momentary (LUFS, 400 ms) |
| 17 | 4 | f32 shortTerm (LUFS, 3 s) |
| 21 | 4 | f32 integrated (LUFS, gated, since the last `meter.reset_loudness`) |

The frame is exactly 25 bytes; any other length is malformed. Silence (and an
integrated value with no block above the absolute gate) is IEEE-754 negative
infinity, the f32 bytes `00 00 80 ff`. While the transport is stopped momentary and
short-term fall to negative infinity and the integrated value holds. With no
authenticated realtime connection the engine builds and sends no loudness frame
(and does not read the meter), while the meter itself keeps running.
`fixtures/protocol/loudness-frames.json` holds byte-exact frames, one of them with
negative infinity, generated by `scripts/generate-protocol-fixtures.js`.

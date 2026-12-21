# SIANN Protocol Automation v0

Date: 2026-12-05

Status: Implemented in `native/libs/command`, `native/libs/realtime`,
`native/libs/playback`, `native/libs/protocol` and `native/apps/engine`
(m6a-write-passes)

## Purpose

Automation is written the way it is in a console: a target is armed with a mode
(Write, Touch or Latch, with Trim on top of Touch or Latch), the transport rolls,
and the fader's values are captured on the audio thread and committed as one
revision per pass (architecture spec, "Automation", Write modes, and Protocol v0
item 37). This document defines the two methods that arm targets, the two events
that report the arm state and the passes, and what a write pass changes about
`gesture.end`. The lanes themselves are document data (`automation_lane`, the
four lane commands, and the `automation.write_pass` command a pass commits:
[Protocol engine v0](protocol-engine-v0.md), Commands).

Envelopes, the token handshake, `expectedRevision` and the idempotency cache are
those of Protocol v0; events are those of `protocol-events-v1.md`.

## Targets

```json
{"ref": "track:trk_1", "param": "gain"}
```

A target is `gain` or `pan` of `track:<id>` or `bus:<id>`, `level` of `send:<id>`
or `gain` of `master:master`. Mute has no lane, and a plugin parameter
(`plugin_slot:<id>`) takes a lane through `automation.add_lane` but no write pass:
both are `invalid_params`. A track, bus or send the heard document does not hold is
`not_found`; the master always exists.

## Arm state

The arm state is engine session state, like `record.arm`: per target a mode and a
trim flag. It is not in the document, not hashed, not journaled and not undoable;
it is not saved, and it is empty after a session is opened or the engine
restarts. At most 64 targets are armed. A revision that removes an armed target's
entity (a command, an undo, a rollback or an applied plan) disarms it and ends its
running pass without a commit; any other revision leaves the arm state alone. Closing a connection disarms nothing.

```json
{"armed": [{"target": {"ref": "master:master", "param": "gain"}, "mode": "touch", "trim": true},
           {"target": {"ref": "track:trk_1", "param": "pan"}, "mode": "write", "trim": false}]}
```

`armed` is sorted by `ref`, then `param` (byte order); `mode` is `write`, `touch`
or `latch`, and `trim` is always present.

## Methods

Both run on the command thread through `ServerOptions::automationPort`
(`protocol::AutomationPort`, which the engine host implements over
`playback::PlaybackEngine`). Without a port each answers `not_supported`. Both
honour `expectedRevision` and are in the idempotency cache. Neither is an MCP tool
(protocol-mcp-v0.md, "Methods without a tool"): arming is session state of the
person at the console, like a gesture; an agent writes automation through the
lane commands, `automation.write_pass` included, in a reviewed plan.

| Method | Params | Result | Errors |
|---|---|---|---|
| `automation.arm` | `{targets: [{ref, param}, ...], mode: "off" \| "write" \| "touch" \| "latch", trim?: boolean}` | `{armed}`, the arm state after the change | `invalid_params`, `not_found`, `too_many_armed`, `not_supported` |
| `automation.arm_state` | `{}` | `{armed}` | `invalid_params` (any param), `not_supported` |

### `automation.arm`

Params: `targets`, 1 to 64 targets; `mode`; `trim`, a boolean omitted while
false. `off` disarms the listed targets; the other modes arm them (a target armed
before takes the new mode and trim). All or nothing: when one target fails,
nothing changes.

Result: `{armed}`, the whole arm state.

Errors: `invalid_params` for a missing, mistyped or extra field (in the params or
in a target), an empty list or more than 64 targets, a target pair the lanes do
not take, a `mode` that is not one of the four, and `trim: true` with `write` or
`off`; `not_found` for a target entity the heard document does not hold;
`too_many_armed` when more than 64 targets would be armed; `not_supported`
without a port. Every change of the arm state publishes `automation.armed`.

### `automation.arm_state`

Params: none (`{}`). Result: `{armed}`. Errors: `invalid_params` for any param,
`not_supported` without a port.

## Passes

A pass belongs to one armed target and exists only while the transport rolls
(architecture spec, "Automation", Write modes, item 4):

- `write` starts when the transport starts rolling, or at arming while it rolls,
  captures the parameter's value whether or not a gesture is open, and ends at
  transport stop or disarm.
- `touch` starts at `gesture.begin` on the target (or when the transport starts
  with the gesture open) and ends at the gesture's end, cancel or lease expiry,
  or at transport stop or disarm.
- `latch` starts as Touch; the gesture's end does not end it, and the last value
  is held until transport stop or disarm.
- `trim` (with Touch or Latch) captures the gesture's difference from its start
  value. What is heard and written is the reference plus that difference, clamped.
  The reference is the target's lane when the target began to be written (at
  `gesture.begin`, or when the transport started with the gesture open); it stays
  the same for every pass until the writing ends, so the passes of a cycle do not
  add up, and an edit of the lane in between is heard only afterwards. A gesture
  taken again after that takes the lane as it then is, the earlier passes
  included. Trim needs a lane on the target that reads and has points at that
  moment, and a start value above minus infinity; otherwise all the passes run
  untrimmed and are reported with `trim: false`.
- A locate or a cycle wrap while the transport rolls ends the pass at the last
  frame before the jump; a new pass starts after it while its start condition
  holds, so each cycle pass is its own revision. A stop wins over a locate that
  follows it: `latch` ends, and the next play captures nothing. A pass in which no
  block was processed commits nothing.
- `session.open`, `session.create` and an orderly shutdown of the engine end the
  running passes and commit them into the session they were written in. No event
  is published for them.

A value that was held for more than a tenth of a second before it changed is
written as a hold and a step: the pass gets a point with the old value one frame
before the change. A shorter gap between two captured values is a moving fader
and stays a ramp.

While a pass is open its value is heard in place of the lane's, and it holds
until the lanes of its commit are live; the two change over in one block. A pass commits exactly one
`automation.write_pass` (one revision, one journal entry) on the side heard (the
auditioned proposal, else main; main while a plan preview is heard, whose values
the pass starts from: its start value and its Trim reference are the preview's,
m5c-engine-audition-ticked), with the actor of the connection that holds the
gesture, else of the one that armed the target. Its `laneId` is the lane that
holds the target, or `lane_` and the first 16 lower-case hex digits of the
SHA-256 of `<ref>/<param>` (with `#<n>` appended for the first free `n` from 1
when a lane on another target holds that id). The pass sets the lane's `read` to
true and does not change the target's static value. A revision whose diff holds
only lanes swaps the lane tables of the live graph without ducking the output.
Passes that end together are one revision each and are heard together.

### `gesture.end` while a pass writes

While a write pass is open on its target, `gesture.end` commits no
`track.set_*`, `bus.set_*`, `send.set_level` or `master.set_gain` and returns
`{target, startValue, value, revision: null, writing: true}`; `gesture.ended`
reports `committed: null`. Without an open pass (the transport stopped, or the
target not armed) `gesture.end` commits as in [Protocol gestures v0](protocol-gestures-v0.md)
and has no `writing` member.

## Events

### `automation.armed`

Published to every subscribed connection after a request or a pump that changed
the arm state, carrying the whole state: `{"type": "automation.armed", "armed":
[...]}`.

### `automation.pass_ended`

Published once per pass that ended, after the `session.changed` (or
`proposal.changed`) of its commit:

```json
{"type": "automation.pass_ended", "target": {"ref": "track:trk_1", "param": "gain"},
 "laneId": "lane_c624c9b21a17cba9", "mode": "touch", "trim": false, "committed": "r12",
 "captured": 182, "thinned": 171}
```

`captured` counts the values the audio thread captured, `thinned` those the
audio thread could not queue plus those thinning dropped; the points added for a
held value are in neither. A pass that could not be committed is dropped:
`committed` is `null` and `error` is `{code, message}`, with the code of the
command that refused it (`too_many_points`), `not_found` when the target's entity
was removed while the pass ran, or `internal_error` when the commit failed
otherwise (the journal could not be written). Passes that end together are
reported one after the other, each after its own `session.changed`. (`committed`, as in `gesture.ended`: the envelope's own
`revision` is the head when the event was published.)

## Capabilities

`engine.capabilities` lists both methods and `features.automationWritePasses`
(whether a port is present); `commands` lists `automation.write_pass`.

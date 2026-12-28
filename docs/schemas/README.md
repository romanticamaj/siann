# Schemas

This directory defines internal SIANN command and observation contracts before implementation code is added.

- [Command journal v1](command-journal-v1.md) records what a bridge run applied to a native session bundle: per plan its hash, base and applied revisions and the document hashes before and after, which `siann rollback` rolls back by revision.
- [Command journal v0](command-journal-v0.md) (historical) was the Ardour engine bridge's journal with session tar snapshots; the bridge no longer reads it.
- [DAWproject export v0](dawproject-export-v0.md) defines the first Cubase-compatible session exchange package.
- [Import pack plan v1](import-pack-plan-v1.md) defines the reviewable import-pack plan, its RFC 8785 (JCS) integrity hash, and the shared JCS fixtures.
- [Intake plan v0](intake-plan-v0.md) defines the AI-to-deterministic-bridge boundary for loose audio inputs.
- [Long record report v1](long-record-report-v1.md) defines the report and the verdict of the long recording run with a kill (`scripts/long-record-run.js`).
- [MIDI take v1](midi-take-v1.md) defines the event file of a MIDI take (`siann.midi_take.v1`) that an instrument track records while it is pending in `media/recording/`.
- [Plan v1](plan-v1.md) defines the engine-side plan with per-entity read and write sets, its lifecycle, and the shared plan hash fixtures.
- [Protocol core v0](protocol-core-v0.md) defines the session, command, plan, proposal, audition and job methods of the native protocol server (session.inspect, session.save, command.execute, command.list, the plan.* lifecycle, proposal.merge, proposal.discard, audition.hear, job.status) with their params, results and errors.
- [Protocol events v1](protocol-events-v1.md) defines the native engine's protocol event stream, gap detection with `session.sync`, the read-model, undo, about and plan review methods (session.sync, session.fetch, session.undo, session.redo, engine.about, plan.list, plan.preview), the binary meter channel and the build's source location.
- [Protocol automation v0](protocol-automation-v0.md) defines the automation write passes: the arm methods (automation.arm, automation.arm_state), the automation.armed and automation.pass_ended events, and gesture.end while a pass writes.
- [Protocol gestures v0](protocol-gestures-v0.md) defines the fader gesture methods (gesture.begin, update, hold, end, cancel), their client lease and the gesture.ended event.
- [Protocol engine v0](protocol-engine-v0.md) defines the transport, engine.status, the device list and selection, session.open's rebind in siann-engine and the session bundle lock.
- [Protocol plugins v0](protocol-plugins-v0.md) defines the plugin slot entity, plugin.instantiate, the plugin registry (plugin.registry, plugin.approve), the editor methods, engine.status plugins[] and render.start's own plugin instances.
- [Protocol peaks v0](protocol-peaks-v0.md) defines the peak pyramid file the engine caches per media file and the `GET /v0/peaks/<hash>` route the renderer draws waveforms from.
- [Protocol LAN v0](protocol-lan-v0.md) defines LAN mode, specified for `m7-lan-mode` and not built yet: the opt-in flags, the TLS listener and its certificate, pairing codes and hashed client tokens, the pairing and client methods, the scope of every method for a LAN client (read-only, operate, approve) and the served UI bundle.
- [Protocol MCP v0](protocol-mcp-v0.md) defines the MCP adapter on the native protocol server: Streamable HTTP framing, the tool table with scopes, the methods without a tool and why, and examples.
- [Session observation v0](session-observation-v0.md) defines the canonical read model consumed by the Studio UI and agent runtime.

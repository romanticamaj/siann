# Long record report v1

`scripts/long-record-run.js` (m6b-hour-run) checks the production-level criterion "one hour of 16-track recording with a forced engine kill at a random time loses at most the last 1 second of audio and no session edits before the last journal fsync" (architecture spec, "Production-level criteria" and "Recording"). It writes one JSON object of schema `siann.long_record_report.v1`. The maintainer's hour is described in the [runbook](../harness/runbook.md), "The M6b one-hour run".

```sh
node scripts/long-record-run.js --device <id> [--input <id>] [--seconds 3600] [--tracks 16] \
  [--kill-at <s> | --seed <n> [--kill-after <s>] | --no-kill] [--bundle <path>] --report <file.json>
```

The exit code is 0 when the verdict passes, 1 when it fails or the run could not finish, 2 for a usage error. The seed and the kill time are printed before the recording starts.

| Option | Meaning |
|---|---|
| `--device`, `--input` | the output and input ids of `engine.devices`; the input defaults to the device. The session is created at the device's rate |
| `--seconds` | how long the recording would run (default 3600) |
| `--tracks` | 1 to 16 mono tracks (default 16); track i records input channel `i % channels`. The verdict asks for 16 whatever is given |
| `--kill-at` | kills the engine at this second |
| `--seed`, `--kill-after` | the kill falls in [`--kill-after`, `--seconds`), drawn from the seed with splitmix64 (defaults: a random seed, 10 s) |
| `--no-kill` | stops the recording after `--seconds` and waits for its commit instead |
| `--bundle` | a new session bundle to record into, kept afterwards. Without it the bundle is a temporary one, removed after a pass and kept after a failure |

## The report

Frames and counters are JSON numbers.

```json
{"schema": "siann.long_record_report.v1",
 "startedAt": "2026-12-20T10:00:00.000Z", "finishedAt": "2026-12-20T10:45:10.000Z",
 "machine": {"platform": "win32", "release": "10.0.26200", "arch": "x64", "cpu": "...", "cpus": 16, "memoryBytes": 34359738368, "node": "v22.11.0"},
 "engine": {"name": "siann-engine", "version": "0.1.0", "...": "engine.about"},
 "device": {"id": "fake", "sampleRate": 48000, "bufferFrames": 256, "...": "engine.status device"},
 "bundle": "D:/run/hour.siann", "mode": "kill", "seed": "42", "killAt": 2651.25, "seconds": 3600, "tracks": 16,
 "recordedSeconds": 2651.26, "killReplyMs": 0.8, "pendingTakes": 16,
 "takes": [{"takeId": "take_3f2a...", "trackId": "trk_long_01", "sampleRate": 48000, "startFrame": 0,
            "capturedAtKill": 127260480, "recovered": 127248384, "lost": 12096, "readable": true, "revision": "r290"}],
 "acknowledged": [{"id": "r1", "kind": "setup", "found": true}, {"id": "r18", "kind": "edit", "found": true}],
 "xruns": 0, "underruns": 0, "srcUnderruns": 0, "overflows": 0, "statusPings": 26512, "maxStatusReplyMs": 14.2,
 "verdict": {"pass": true, "reasons": []}}
```

- `capturedAtKill` is the transport position read just before the kill minus the take's `startFrame`. The position is ahead of the last captured frame by the record offset, so the loss is overstated by it. `killReplyMs` is the time from that request to the kill: `lost` does not hold the audio captured in it, and the verdict adds it to each take's loss. With `mode` `stop` it is the transport position read just before the stop: the session is new, so the recording began at frame 0 and the position is its length. `recordedSeconds` is the clock's time to the same moment.
- `recovered` is the length of the take's clips in the document after its `record.recover_take` job (with `stop`, after the recording's commit), and `lost` is the difference, at least 0.
- `readable` is true when the media file holds every frame the clips name and the last frame of each clip can be read. Otherwise `error` says what is wrong. `durableFrames` (with `stop`: the frames the engine says it wrote for the take), `endedBy` and `overflows` are there when the engine reports them for the take.
- `acknowledged` are the revisions the engine answered a commit with: the setup (`setup`) and one edit every 10 s (`edit`). `found` is true when the restarted engine still has the revision and it is on the parent chain of main's head in `journal.ndjson`.
- The counters are the last `engine.status` before the kill; `maxStatusReplyMs` is the longest reply to the status ping sent every 100 ms, a reply still out at the kill counted with the time it had waited. `overflows` is the sum over the takes. They are reported, not judged.
- A run that could not finish has `error {code, message}` and every field it got to, and its verdict fails.

## The verdict

`verdict(report)` in `src/longrun/verdict.js` is a pure function with the criterion's numbers as constants. It passes when all of these hold, and otherwise names each fault in `reasons`:

- exactly 16 takes, one on each of 16 tracks. An overflow makes more and fails the run;
- every take recovered at most one second of frames, at its own rate, short of what was captured;
- every acknowledged revision is in main's history, and there is at least one;
- every take is readable to its last frame;
- with `--no-kill`, the stop ended every take (`endedBy` `stop`), its clips hold every frame the engine wrote and reach the transport position read just before the stop, and no take is left pending. The engine ends the takes one after the other, so clips run past that position by different lengths;
- the run finished.

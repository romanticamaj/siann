# MIDI take v1

A MIDI take (m6b-midi-record; architecture spec, "MIDI", MIDI recording) is the events an armed instrument track captured during a recording. While it is pending it lives in the session bundle's `media/recording/` as two files:

- `<takeId>.json`, the take manifest (`siann.take_manifest.v1`, as for an audio take) with `kind: "midi"` and `channels` 0. It is durable when the take begins, before any event. `startPosition` (a decimal string, written before the first event reaches the file) is the stamp of the first captured span: the timeline position of the take's start is `startPosition - recordOffset`, the record position R. A manifest without `kind` is an audio take's, so manifests written before m6b-midi-record still read.
- `<takeId>.midi`, the event file of schema `siann.midi_take.v1`, below.

## The event file

All integers are little endian.

| Offset | Bytes | Field |
|---|---|---|
| 0 | 8 | the magic `SIANNMID` (ASCII) |
| 8 | 4 | the version, 1 |
| 12 | 4 | zero |
| 16 | 16 x n | the records |

Every record has 16 bytes:

| Offset | Bytes | Field |
|---|---|---|
| 0 | 1 | `kind`: 1 an event, 2 a position |
| 1 | 1 | `status`: an event's status byte (0x80 to 0xEF); 0 in a position record |
| 2 | 1 | `data1`: 0 to 127; 0 in a position record |
| 3 | 1 | `data2`: 0 to 127 (0 for program change and channel pressure); 0 in a position record |
| 4 | 4 | zero |
| 8 | 8 | `stamp`, a signed 64-bit integer: an event's stamp, or the stamp the take has been captured up to |

An event's timeline position is its stamp less the manifest's `recordOffset` (for a loop recording, whose stamps run on over its wraps, its place in the loop: `left + (position - right) mod (right - left)` once past `right`). The record offset is the latency of what the performer hears (the monitored path and the device output) plus the constant delay of MIDI input ("Latency model", Recording offset).

## Writing

The writer creates the file with its header when the take begins. Each checkpoint (every 500 ms) it appends the events captured since the last one, in the order they were played, then a position record: the stamp the audio thread had captured up to before those events were taken from the outbox, so every event before that stamp is in the file before it. It then flushes the file to stable storage. The end of a take appends the remaining events and a last position record.

## Reading

A reader keeps the whole records. A file whose length less the header is not a multiple of 16 has a torn last record, which is trimmed (the repair rewrites nothing else); a record whose `kind` is neither 1 nor 2 ends the file there as well. The take ends at the last position record: events after it are dropped, and a file without one holds no committable range. The stamps of the events are not required to be ordered; a reader that commits them keeps their order within a stamp.

## Commit

At the commit the events become MIDI clips (`midi_clip.place`), in the recording's one revision: `mclp_<takeId>` from the tick of R to the tick of the end, `mclp_<takeId>_<n>` for the n-th pass of a loop recording, and `_p<k>` added to a part after 65,536 events. The values read back are checked first: a `startPosition`, a `recordOffset`, an end stamp or a loop's `right` outside the timeline's range (2^42 frames either way), or more than 65,536 passes, is `invalid_take`, and the take stays pending for a reject; an event whose stamp lies outside the take is left out. Once that revision is journaled, both files move to `trash/`; they are never deleted. See [Protocol engine v0](protocol-engine-v0.md), Recording, MIDI takes.

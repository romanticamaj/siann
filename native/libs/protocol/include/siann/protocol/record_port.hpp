#pragma once

// The protocol server's way to recording (m5b-engine-record; architecture spec,
// "Recording", Protocol v0 item 28; docs/schemas/protocol-engine-v0.md). The
// engine host implements it beside TransportPort and hands it to the server in
// ServerOptions::recordPort. Every call runs on the command thread. Refusals are
// TransportPortError (no_device, no_input, not_found, nothing_armed,
// invalid_state) or session::SessionError (take_not_found, take_has_no_audio,
// not_found), whose codes the server passes through. While recording, and until
// its commit, a new head of main that removes or re-routes a track being recorded
// is refused with track_recording (the engine host's
// session::Session::setHeadGuard).

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "siann/command/history.hpp"
#include "siann/hash/json.hpp"
#include "siann/protocol/transport_port.hpp"
#include "siann/session/takes.hpp"

namespace siann::protocol {

// One take of the current recording, or of the last one once it ended.
struct RecordTakeState {
    std::string takeId;
    std::string trackId;
    // Where the take lands: its first frame's position minus the record offset;
    // empty until that frame is captured.
    std::optional<std::int64_t> startFrame{};
    std::int64_t durableFrames = 0;
    // Set once the take ended: stop, overflow, disk or device. An overflow ends a
    // take while the recording goes on in another take of the same track, listed
    // after it (m6b-overflow-continue); every other end is the whole recording's.
    std::optional<std::string> endedBy{};
    std::uint64_t overflows = 0;
    // m6b-loop-takes: the pass of a loop recording the playhead is in, from 1; once
    // the take ended, the pass of its last frame. 1 in any other recording.
    std::int64_t pass = 1;
    // m6b-midi-record: "audio" or "midi". A MIDI take's durableFrames are the
    // timeline frames its last flushed position record covers.
    std::string kind = "audio";

    friend bool operator==(const RecordTakeState&, const RecordTakeState&) = default;
};

// The range a loop recording repeats, [left, right) in session frames.
struct RecordLoop {
    std::int64_t left = 0;
    std::int64_t right = 0;

    friend bool operator==(const RecordLoop&, const RecordLoop&) = default;
};

// record.arm's result and record.changed's payload.
struct RecordState {
    bool recording = false;
    // The recording has ended and its takes are being prepared for their one
    // revision, which comes before this turns false (m6b-commit-off-thread).
    bool committing = false;
    std::vector<std::string> armed{};  // track ids, in id order
    std::vector<RecordTakeState> takes{};
    // Set while a loop recording runs (m6b-loop-takes).
    std::optional<RecordLoop> loop{};

    friend bool operator==(const RecordState&, const RecordState&) = default;
};

// A take in media/recording/ that is neither recorded nor committed now (left by a
// crash, or by a commit that failed): what session.sync and the auth reply list.
struct PendingTake {
    std::string takeId;
    std::string trackId;
    int channels = 1;
    std::int64_t sampleRate = 0;
    std::optional<std::int64_t> startFrame{};
    std::optional<std::string> endedBy{};
    std::optional<std::uint64_t> overflows{};
    std::string kind = "audio";  // m6b-midi-record: "audio" or "midi" (channels 0)
};

class RecordPort {
public:
    virtual ~RecordPort() = default;

    // record.arm: engine state, never a revision.
    virtual RecordState arm(const std::string& trackId, bool armed) = 0;
    // transport.record: true begins a take per armed track and plays (invalid_state
    // while the last recording commits); false ends the recording, which then
    // commits as one revision in a later tick of the host.
    virtual TransportState record(bool enabled) = 0;
    virtual RecordState recordState() const = 0;
    // m5b-engine-monitoring: features.monitoring, true when the engine records
    // input (its driver has a capture bank).
    virtual bool monitoringAvailable() const { return true; }
    virtual std::vector<PendingTake> pendingTakes() const = 0;
    // record.recover_take {accept: false}: moves a pending take to trash/; again, the
    // same. invalid_state for a take being recorded or committed.
    virtual void discardPending(const std::string& takeId) = 0;
    // record.recover_take {accept: true}, what is refused at once: invalid_state for
    // a take being recorded or committed, take_not_found, take_has_no_audio,
    // not_found (trackId). Returns the revision that already committed the take, or
    // nullptr when it is to be prepared (session::prepareTake, on the jobs worker)
    // and committed with commitRecovered.
    virtual const command::Revision* checkRecover(const std::string& takeId,
                                                  const std::optional<std::string>& trackId) = 0;
    // Commits a prepared take with `actor` and `time`: on `trackId` when given, else
    // on the take's own track, or on a new track when main's head has lost it.
    // Throws what session::commitPrepared throws; the take then stays pending.
    virtual const command::Revision& commitRecovered(const session::PreparedTake& take,
                                                     const std::optional<std::string>& trackId, std::string actor,
                                                     std::string time) = 0;
};

// The record state as JSON: {recording, committing, armed, loop, takes: [{takeId,
// trackId, kind, startFrame, durableFrames, pass, endedBy?, overflows?}]}, 64-bit values as
// decimal strings, startFrame null until known, loop {left, right} or null, and pass
// a number.
json::Object recordStateJson(const RecordState& state);

// The pending takes as JSON: [{takeId, trackId, kind, channels, sampleRate,
// startFrame, endedBy?, overflows?}].
json::Value pendingTakesJson(const std::vector<PendingTake>& takes);

}  // namespace siann::protocol

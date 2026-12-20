#pragma once

// Recorded takes (architecture spec, "Recording"). A take lives in
// media/recording/ as <takeId>.wav plus <takeId>.json until it is committed:
//
//   beginTake       writes the manifest durably before recording starts
//   markTakeStart   records the timeline position of the first frame, before
//                   the first audio is written (Recorder's onStart)
//   markTakeEnd     records why the take ended (endedBy) and its overflows
//   prepareTake     repairs a closed take's file, hashes it streamed and writes
//                   its peak pyramid, in one pass of bounded memory; any thread,
//                   it touches that take's files only (m6b-commit-off-thread)
//   commitPrepared  moves the prepared files of one recording into
//                   content-addressed media and commits a media.add and a
//                   clip.place per take as ONE revision; if the commit fails,
//                   every file moves back and every take stays pending
//   commitTakes     prepareTake for each take, then commitPrepared, all on the
//                   calling thread (siann-cli)
//   commitTake      the same for one take; after a crash it recovers a pending
//                   take, and a repeat answers the revision that committed it.
//                   A TakePlacement puts it on another track or on a new one
//                   (a take whose own track is gone)
//   discardTake     moves the files to trash/; takes are never deleted, and a
//                   repeat finds nothing left to move
//
// The clip is placed at startPosition - recordOffset (spec, "Latency model").
// A committed take's media id is med_<takeId> and its clip id clp_<takeId>.
//
// A take of a loop recording (m6b-loop-takes) is one file too; its passes are
// clips cut from it (passClips), each on its own lane, with one pass heard.

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "siann/command/history.hpp"
#include "siann/hash/sha256.hpp"
#include "siann/session/session.hpp"

namespace siann::session {

// The range of a loop recording, [left, right), and the pass (from 1) the take's
// first frame belongs to: 1, or later for a take that continues after an overflow.
struct TakeLoop {
    std::int64_t left = 0;
    std::int64_t right = 0;
    std::int64_t pass = 1;

    friend bool operator==(const TakeLoop&, const TakeLoop&) = default;
};

struct TakeManifest {
    std::string takeId;   // entity ID rules, at most 60 characters
    std::string trackId;
    int channels = 1;
    std::int64_t sampleRate = 48'000;
    std::int64_t recordOffset = 0;              // samples
    std::optional<std::int64_t> startPosition;  // timeline sample of the first frame
    // m5b-engine-record, optional: why the take ended ("stop", "overflow",
    // "disk" or "device") and the blocks an overflow lost. A manifest written
    // before has neither.
    std::optional<std::string> endedBy;
    std::optional<std::uint64_t> overflows;
    // m6b-loop-takes, optional: set for a take of a loop recording.
    std::optional<TakeLoop> loop;
};

// A clip cut from a take.
struct PassClip {
    std::string clipId;
    std::int64_t pass = 1;         // of the recording
    std::int64_t position = 0;     // timeline frames
    std::int64_t sourceStart = 0;  // frames of the take
    std::int64_t length = 0;
    int lane = 0;
    bool complete = false;  // it reached the right locator
    bool muted = false;
};

// The clips of a take that has a start and holds `frames` frames. Without a loop:
// one, clp_<takeId>, unmuted on lane 0. With one, C0 = startPosition - recordOffset
// and L = right - left: clp_<takeId> is [C0, right), then clp_<takeId>_<n> (n from
// 2) starts at left with L frames, the last one shorter; none has no frames. The
// n-th is pass loop.pass + n - 1 of the recording, on lane pass - 1 (kMaxClipLane
// at most). Heard (not muted) is the last pass that reached the right locator, or
// the last one when none did; commitPrepared decides that over all the takes of a
// track.
std::vector<PassClip> passClips(const TakeManifest& manifest, std::int64_t frames);

std::filesystem::path takeAudioPath(const std::filesystem::path& bundle, const std::string& takeId);
std::filesystem::path takeManifestPath(const std::filesystem::path& bundle, const std::string& takeId);

TakeManifest readTakeManifest(const std::filesystem::path& file);

// Validates the take against the session (track exists, rate matches) and
// writes its manifest. Returns the WAV path the recorder should write. A take with
// a loop has an id of at most 48 characters (its clips add "_<n>").
std::filesystem::path beginTake(const Session& session, const TakeManifest& manifest);

// Safe from any thread: touches only the take's manifest file. `pass` is the pass
// that start belongs to; a manifest without a loop ignores it.
void markTakeStart(const std::filesystem::path& bundle, const std::string& takeId, std::int64_t startPosition,
                   std::int64_t pass = 1);

// Safe from any thread: touches only the take's manifest file.
void markTakeEnd(const std::filesystem::path& bundle, const std::string& takeId, const std::string& endedBy,
                 std::uint64_t overflows);

// Takes in media/recording that were never committed or discarded.
std::vector<TakeManifest> pendingTakes(const std::filesystem::path& bundle);

// Bytes read in order, so a hash needs no whole file in memory.
class ByteSource {
public:
    virtual ~ByteSource() = default;
    // Fills `into` from its start and returns the bytes read; 0 at the end.
    virtual std::size_t read(std::span<std::uint8_t> into) = 0;
};

inline constexpr std::size_t kHashBufferBytes = std::size_t{1} << 20;

// SHA-256 of everything the source yields, read into one buffer of bufferBytes.
// `tap` sees each piece after it was hashed; what it throws ends the pass.
hash::Digest hashStream(ByteSource& source, std::size_t bufferBytes = kHashBufferBytes,
                        const std::function<void(std::span<const std::uint8_t>)>& tap = {});

// A closed take, ready for the command thread to commit.
struct PreparedTake {
    TakeManifest manifest;
    std::int64_t frames = 0;  // complete frames the repair kept
    hash::Digest contentHash{};
    std::filesystem::path audio;      // still in media/recording/
    std::filesystem::path peaksFile;  // peaks/<hash hex>.peaks
    bool peaksCreated = false;        // this preparation made peaksFile
};

// Any thread, for a take whose recorder has closed its file; never touches the
// Session. Repairs the file, then reads it once, in pieces of kHashBufferBytes,
// for the content hash and the peak pyramid, and writes the pyramid to peaks/.
// The pyramid is a cache: one that cannot be made or written (a take longer than a
// pyramid holds, a full disk) is left out, and the take still prepares. `cancel`
// is checked between pieces. Throws SessionError: take_not_found,
// take_has_no_audio, cancelled; media::MediaError (the repair), io::IoError.
PreparedTake prepareTake(const std::filesystem::path& bundle, const std::string& takeId,
                         const std::atomic<bool>* cancel = nullptr);

// prepareTake for every take of a recording, in order; when one fails, the ones
// before it are discarded (discardPrepared).
std::vector<PreparedTake> prepareTakes(const std::filesystem::path& bundle, const std::vector<std::string>& takeIds,
                                       const std::atomic<bool>* cancel = nullptr);

// Removes the pyramid a preparation wrote when its take is not committed after
// all; the take stays pending. Never throws.
void discardPrepared(const PreparedTake& prepared) noexcept;

// Where a take is placed (m5b-engine-record). By default on the track
// its manifest names. `trackId`: on that existing track instead. `newTrack`: on
// a new track trk_<takeId> with the take's channels, named after the take and
// added last, in the same revision (for a take whose own track was removed).
struct TakePlacement {
    std::optional<std::string> trackId;
    bool newTrack = false;
};

// Command thread: one revision for every take of a recording, on one placement: a
// media.add per take and a clip.place per clip of passClips, with a clip.set_mute
// for each pass that is not heard.
// Throws SessionError: invalid_take (no take, or one named twice; trackId and
// newTrack both given), take_not_found, take_has_no_audio, not_found
// (placement.trackId); and whatever the commit throws, after moving every file
// back. A failure discards the preparations (discardPrepared).
const command::Revision& commitPrepared(Session& session, const std::vector<PreparedTake>& takes,
                                        const TakePlacement& placement, std::string actor, std::string time);

// prepareTake for each take and commitPrepared on the takes' own tracks. Throws
// what they throw.
const command::Revision& commitTakes(Session& session, const std::vector<std::string>& takeIds, std::string actor,
                                     std::string time);

// The revision that committed a take (the first to hold its media entity), or
// nullptr.
const command::Revision* revisionOfTake(const Session& session, const std::string& takeId);

// Throws SessionError: take_not_found (also for a take that was discarded),
// take_has_no_audio, not_found (placement.trackId names no track on main's
// head), invalid_take (trackId and newTrack both given). A take already
// committed answers the revision that committed it and commits nothing.
const command::Revision& commitTake(Session& session, const std::string& takeId, std::string actor,
                                    std::string time, const TakePlacement& placement = {});

// Throws SessionError take_not_found for a take that is neither pending nor in
// trash/; a take already in trash/ is left as it is.
void discardTake(const Session& session, const std::string& takeId);

}  // namespace siann::session

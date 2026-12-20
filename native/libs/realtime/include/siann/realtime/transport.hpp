#pragma once

// Transport orchestration (architecture spec, revision 3.1, "Locate").
//
// locate(target) takes a new generation and asks the butler to prepare the
// target at once. The dispatcher's tick() sends the locate to the audio thread
// through the driver's transportInbox when the butler is ready for that
// generation, or when it has not become ready within readyTimeout; the late
// locate then proceeds and the streams count underruns until their data
// arrives. Only the newest locate is ever pending, so a newer one cancels an
// older one that has not been sent.
//
// Play from stop is a locate to the current position that carries the start:
// the audio thread moves the playhead and starts it at the same block
// boundary. stop() pauses at once. A start can name its position and carry a
// count-in (m5b-engine-punch-count-in): one locate to that position whose start
// waits for the count-in on the audio thread; it counts as playing meanwhile.
//
// Cycle (m5-ui-engine-loop-click, spec "Realtime data flow", "Cycle"): while
// cycle is on and a region (the heard document's locators) is set, tick() arms
// the wrap: a new generation, the butler asked to prepare the left locator
// under it, and the driver told {left, right, generation}. Once the audio
// thread has applied that wrap, the next tick arms the next one, so the butler
// prepares it in the slot the wrap freed. A user locate (or a play from stop)
// disarms the wrap until it has been applied; its generation is newer, so it
// cancels a prepared wrap at the butler too. A loop recording's range stands in
// for both the flag and the region while it runs (setLoopOverride).
//
// locate(), play(), stop(), setCycle(), setRegion() and the getters may be
// called from any non-realtime thread; tick() runs on the control dispatcher's
// thread, the single producer of transportInbox and the driver's cycle inbox.
// Nothing here runs on the audio thread.

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <mutex>
#include <optional>
#include <utility>

#include "siann/realtime/disk_stream.hpp"
#include "siann/realtime/graph_driver.hpp"

namespace siann::realtime {

class Transport {
public:
    struct Options {
        std::chrono::milliseconds readyTimeout{1'000};
    };

    struct Status {
        bool playing = false;
        std::int64_t position = 0;
        std::uint64_t generation = 0;
        bool pendingLocate = false;
        std::uint64_t lateLocates = 0;
        std::uint64_t underruns = 0;  // summed over the butler's streams
    };

    Transport(GraphDriver& driver, Butler& butler, Options options);
    Transport(const Transport&) = delete;
    Transport& operator=(const Transport&) = delete;

    // A new generation; the butler starts preparing the target immediately.
    void locate(std::int64_t target);

    // While stopped: a locate to position() carrying the start (a pending
    // locate just gains the start). While playing: nothing.
    void play();
    // While stopped: a locate to `from` (position() when empty) carrying the
    // start and `countIn`. While playing or counting in: nothing.
    void play(std::optional<std::int64_t> from, CountIn countIn);

    // Pauses the playhead at the next block. A pending locate is kept but no
    // longer starts the transport, and neither does one already sent.
    void stop();

    // Cycle on or off; takes effect on the next tick. Not a revision.
    void setCycle(bool enabled);
    bool cycle() const;
    // The cycle range, [left, right) in session frames, or none.
    void setRegion(std::optional<std::pair<std::int64_t, std::int64_t>> region);
    // The range of a loop recording (m6b-loop-takes): while set, the wrap is armed
    // for it whatever setCycle and setRegion say; cleared, they rule again.
    void setLoopOverride(std::optional<std::pair<std::int64_t, std::int64_t>> range);

    // Dispatcher thread. Sends the pending locate when the butler is ready or
    // the timeout (counted from the first tick that saw it) has passed.
    // Returns the number of commands sent (0 or 1); a full transportInbox
    // keeps the locate pending for the next tick.
    std::size_t tick(std::chrono::steady_clock::time_point now = std::chrono::steady_clock::now());

    // True while the playhead advances, or a start is pending, on its way to
    // the audio thread or waiting for its count-in.
    bool playing() const;
    // The pending or sent target until the audio thread has applied it, then
    // the playhead.
    std::int64_t position() const;
    std::uint64_t generation() const;
    bool pendingLocate() const;
    // Locates that proceeded without the butler being ready.
    std::uint64_t lateLocates() const;
    Status status() const;

private:
    struct Pending {
        std::uint64_t generation = 0;
        std::int64_t target = 0;
        bool play = false;
        std::optional<std::chrono::steady_clock::time_point> seenAt;  // first tick
        CountIn countIn{};
    };
    struct Sent {
        std::uint64_t generation = 0;
        std::int64_t target = 0;
        bool play = false;
    };

    struct Armed {
        std::uint64_t generation = 0;
        std::int64_t left = 0;
        std::int64_t right = 0;
    };

    bool playingLocked() const noexcept;
    std::int64_t positionLocked() const noexcept;
    bool sentUnapplied() const noexcept;
    std::size_t sendPendingLocked(std::chrono::steady_clock::time_point now);
    void tickCycleLocked();

    GraphDriver& driver_;
    Butler& butler_;
    Options options_;
    mutable std::mutex mutex_;
    std::optional<Pending> pending_;
    std::optional<Sent> sent_;  // the last command sent
    std::uint64_t generation_ = 0;
    std::uint64_t lateLocates_ = 0;
    bool cycle_ = false;
    std::optional<std::pair<std::int64_t, std::int64_t>> region_;
    std::optional<std::pair<std::int64_t, std::int64_t>> loopOverride_;
    std::optional<Armed> armed_;  // the wrap the driver was last told about
};

}  // namespace siann::realtime

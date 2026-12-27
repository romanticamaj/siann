#pragma once

// Disk streaming (architecture spec, revision 3.1, "Locate" and the
// `diskRing[track][2]` and `butlerRequest` queues).
//
// The butler renders each streamed track's clips from media readers into a
// FrameRing; the audio thread's StreamingPlayerNode only reads rings. Every
// track has two slots. Slot ownership is one atomic value:
//   0            the butler owns the slot (free or filling)
//   g (1..)      ready and offered for locate generation g
//   kLive        the audio thread is reading it
// The audio thread claims an offered slot with compare-exchange g -> kLive;
// the butler withdraws an offer with compare-exchange g -> 0. Exactly one of
// them wins, so the butler never resets a slot the audio thread is reading.
//
// Streams come and go while playing (revision 3.1, "State migration"): the
// command thread asks the butler to add a stream (prefilled from a start
// position) or remove one through the `butlerControl` queue; completions are
// the stream's ready() and released() flags. A player aligns to the timeline
// by position: the live slot's start plus the frames it consumed, compared
// with the block start.

#include <atomic>
#include <chrono>
#include <cstdint>
#include <limits>
#include <memory>
#include <mutex>
#include <optional>
#include <thread>
#include <vector>

#include "siann/graph/graph.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/host/interfaces.hpp"
#include "siann/rt/spsc_queue.hpp"

namespace siann::realtime {

// A planar single-producer single-consumer ring of audio frames.
class FrameRing {
public:
    FrameRing(int channels, std::size_t capacityFrames);

    int channels() const noexcept { return static_cast<int>(data_.size()); }
    std::size_t capacity() const noexcept { return mask_ + 1; }

    // Producer.
    std::size_t writable() const noexcept;
    std::size_t write(const host::AudioBufferView& source, std::size_t frames) noexcept;

    // Consumer. Reads into destination starting at `offset`.
    std::size_t readable() const noexcept;
    std::size_t read(const host::AudioBufferView& destination, int offset, std::size_t frames) noexcept;
    std::size_t skip(std::size_t frames) noexcept;
    // Frames read or skipped since the last reset.
    std::size_t consumed() const noexcept { return read_.load(std::memory_order_relaxed); }

    // Only while neither side is using the ring.
    void reset() noexcept;

private:
    std::vector<std::vector<float>> data_;
    std::size_t mask_;
    alignas(rt::kCacheLine) std::atomic<std::size_t> write_{0};
    alignas(rt::kCacheLine) std::atomic<std::size_t> read_{0};
};

struct StreamClip {
    std::int64_t timelineStart = 0;  // samples
    std::int64_t sourceStart = 0;    // media frames
    std::int64_t length = 0;         // frames
    float gain = 1.0f;
    std::shared_ptr<host::MediaReader> reader;  // used by the butler thread only
    graph::ClipFade fade{};                     // m5b-engine-clip-fades
};

class Butler;

class DiskStream {
public:
    static constexpr std::uint64_t kLive = std::numeric_limits<std::uint64_t>::max();

    DiskStream(int channels, std::vector<StreamClip> clips, std::size_t ringFrames);

    int channels() const noexcept { return channels_; }
    std::uint64_t underruns() const noexcept { return underruns_.load(std::memory_order_relaxed); }
    // The butler took the stream and prefilled its first slot.
    bool ready() const noexcept { return ready_.load(std::memory_order_acquire); }
    // The butler dropped the stream after removeStream(); it may be destroyed.
    bool released() const noexcept { return released_.load(std::memory_order_acquire); }
    // Audio side (the one thread that processes the graph holding the player;
    // m6c-bounce: the offline-render thread): true when the player could read
    // [position, position + frames) now without an underrun, in the slot of the
    // newest locate it heard.
    bool covers(std::int64_t position, std::size_t frames) const noexcept;

private:
    friend class Butler;
    friend class StreamingPlayerNode;

    struct Slot {
        Slot(int channels, std::size_t frames) : ring(channels, frames) {}
        FrameRing ring;
        std::atomic<std::uint64_t> state{0};
        std::int64_t start = 0;  // timeline position of the slot's first frame
    };

    int channels_;
    std::vector<StreamClip> clips_;
    std::unique_ptr<Slot> slots_[2];
    std::atomic<std::uint64_t> underruns_{0};
    std::atomic<bool> ready_{false};
    std::atomic<bool> released_{false};
    Butler* butler_ = nullptr;

    // Audio side. The butler sets liveSlot_ and generation_ before ready().
    int liveSlot_ = 0;
    std::uint64_t generation_ = 0;  // the locate generation the live slot belongs to
    // The newest locate generation a graph told the player about. Written only
    // by the audio thread, also before ready(), so the butler never touches it.
    std::uint64_t heard_ = 0;

    // Butler side.
    int butlerLive_ = 0;
    std::int64_t liveWritePosition_ = 0;
    struct Pending {
        bool active = false;
        std::uint64_t generation = 0;
        int slot = 1;
        std::int64_t writePosition = 0;
        bool offered = false;
    } pending_;
};

// Plays a DiskStream on the audio thread.
class StreamingPlayerNode final : public graph::Node {
public:
    explicit StreamingPlayerNode(DiskStream& stream) : stream_(stream) {}
    int outputChannels() const override { return stream_.channels(); }
    void process(const graph::ProcessContext& context, std::span<const graph::AudioBufferView> inputs,
                 const graph::AudioBufferView& output) noexcept override;
    void onLocate(std::uint64_t generation, std::int64_t position) noexcept override;

private:
    bool tryClaim(std::uint64_t generation) noexcept;
    // Switches to the slot of the newest heard locate if needed; false while
    // its data is not offered yet.
    bool follow() noexcept;
    DiskStream& stream_;
};

class Butler {
public:
    struct Options {
        std::size_t prefillFrames = 12'000;  // 250 ms at 48 kHz
        std::size_t chunkFrames = 1'024;
        std::chrono::microseconds idle{500};
    };

    explicit Butler(Options options);
    ~Butler();
    Butler(const Butler&) = delete;
    Butler& operator=(const Butler&) = delete;

    // Before start(): registers a stream and fills its first slot from 0 at once.
    void addStream(DiskStream& stream);

    // Any non-realtime thread, also while running: queues a request that the
    // next pass handles. An added stream is prefilled from `startPosition` and
    // then reports ready(); a removed stream is no longer filled and reports
    // released(). The stream must outlive released(). Throws std::length_error
    // when the request queue is full.
    //
    // `generation` is the newest locate generation the audio thread had applied
    // when `startPosition` was read (GraphDriver::appliedLocate(), read
    // before the playhead). When the butler has prepared a newer locate, the
    // stream joins it: a second slot is prefilled from that locate's target and
    // offered under its generation, and the player switches to it once a graph
    // tells it about that locate (directly, or when the driver replays the
    // last applied locate on a graph it swaps in).
    void addStream(DiskStream& stream, std::int64_t startPosition, std::uint64_t generation);
    void removeStream(DiskStream& stream);

    void start();
    void stop();

    // Any non-realtime thread: prepare a locate. A newer generation replaces
    // an older one that has not been claimed yet.
    void seek(std::uint64_t generation, std::int64_t target);

    // True when every stream has offered (or already claimed) `generation`.
    bool ready(std::uint64_t generation) const noexcept {
        return generation != 0 && readyGeneration_.load(std::memory_order_acquire) == generation;
    }

    // One pass of the butler loop; tests call it instead of start().
    void runOnce();

    // Any non-realtime thread: underruns summed over every registered stream.
    std::uint64_t underruns() const noexcept;

private:
    friend class StreamingPlayerNode;
    struct Release {
        DiskStream* stream = nullptr;
        int newLive = 0;
    };
    struct Control {
        DiskStream* stream = nullptr;
        bool add = true;
        std::int64_t start = 0;
        std::uint64_t generation = 0;
    };
    static constexpr std::size_t kMaxControl = 1'024;

    void pushControl(const Control& request);
    void takeStream(DiskStream& stream, std::int64_t startPosition, std::uint64_t generation);

    void render(DiskStream& stream, std::int64_t position, std::size_t frames);
    void topUp(DiskStream& stream, int slot, std::int64_t& writePosition, std::size_t limit);
    bool releaseSlot(const Release& release) noexcept;  // audio thread

    Options options_;
    // Changed and walked on the butler thread; streamsMutex_ guards the changes
    // against underruns(), the only reader on another thread. The audio thread
    // never touches either.
    std::vector<DiskStream*> streams_;
    mutable std::mutex streamsMutex_;
    rt::SpscQueue<Release> releases_{256};
    std::mutex seekMutex_;
    std::optional<std::pair<std::uint64_t, std::int64_t>> seekRequest_;
    std::atomic<std::uint64_t> readyGeneration_{0};
    std::optional<std::pair<std::uint64_t, std::int64_t>> lastSeek_;  // butler thread
    std::mutex controlMutex_;
    std::vector<Control> control_;
    std::vector<std::vector<float>> scratch_;
    std::vector<float*> scratchPointers_;
    std::vector<std::vector<float>> readBuffer_;
    std::vector<float*> readPointers_;
    std::thread thread_;
    std::atomic<bool> running_{false};
};

}  // namespace siann::realtime

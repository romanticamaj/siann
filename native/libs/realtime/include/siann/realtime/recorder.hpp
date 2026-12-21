#pragma once

// Recording (architecture spec, "Recording" and the `recordOutbox` queue). The
// audio thread copies input blocks into an SPSC frame ring together with the
// timeline position of the first captured frame; a writer thread drains the
// ring into a take writer (a WavStreamWriter) and checkpoints the file every
// 500 ms. A block that does not fit (the writer fell behind) ends the take: it
// is counted as an overflow and nothing later is captured, so a take is always
// one contiguous run of the input.
//
// m6b-writer-stall: a checkpoint has two halves. The writer side rewrites the
// header and hands the file to the operating system; a flush thread per take
// waits for stable storage, so a slow disk never stops the drain loop. Frames
// count as durable (durableFrames, onCheckpoint) once the flush that covers them
// is done. One flush runs at a time; meanwhile the writer side keeps appending
// and rewriting the header.
//
// Before the first audio is written, the writer thread calls onStart with the
// timeline position of the first frame, so the session can make the take
// manifest durable: any audio on disk always has a known position.
//
// m5b-engine-record: every end is named (EndedBy). A failure of the take writer
// or of onStart is caught where it happens (the writer thread, or whoever calls
// drain()), never escapes, ends the take as `disk` and keeps what was written;
// the audio thread captures nothing more. A recorder with room for N channels
// records a take of fewer (start's takeChannels), so each capture bank slot
// records a mono or a stereo take from one preallocated ring.
//
// m5b-engine-punch-count-in: a take can be given a capture window [from, until)
// in stamp positions when it starts; the audio thread keeps only the frames
// inside it, mid-block at both ends, and captureEnded() turns true once the
// window's end has passed (the owner then ends the take as asked: stop).

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <limits>
#include <memory>
#include <mutex>
#include <optional>
#include <string_view>
#include <thread>
#include <vector>

#include "siann/host/buffer.hpp"
#include "siann/media/wav_stream_writer.hpp"
#include "siann/realtime/capture_loop.hpp"
#include "siann/realtime/disk_stream.hpp"

namespace siann::realtime {

// Why a take ended (spec, "Recording"): asked for (or maxFrames reached), a
// block that did not fit the ring, a failure of the writer, or the device
// stopping (set by the owner; the recorder never reports it).
enum class EndedBy : std::uint8_t { stop, overflow, disk, device };

// "stop", "overflow", "disk" or "device".
std::string_view endedByName(EndedBy endedBy) noexcept;

// Where a take's frames go: a WavStreamWriter unless Recorder::Options::
// writerFactory says otherwise (tests inject a failing or a slow disk). Used on
// the writer side only, except flush().
class TakeWriter {
public:
    virtual ~TakeWriter() = default;
    // The take's timeline position in samples, never negative. Called once, after
    // onStart and before the first append().
    virtual void setTimeReference(std::int64_t /*samples*/) {}
    virtual void append(const host::AudioBufferView& source, int frames) = 0;
    // Makes the file name every appended frame and hands it to the operating
    // system, without waiting for stable storage. Returns the frames it names.
    virtual std::int64_t checkpoint() = 0;
    // Waits until what earlier checkpoints named is on stable storage. Called on
    // the flush thread while append() and checkpoint() run on the writer side;
    // never during close().
    virtual void flush() = 0;
    // Names every frame, flushes and closes.
    virtual void close() = 0;
    virtual std::int64_t frames() const noexcept = 0;
};

// The stamps a take keeps, [from, until). The default keeps every frame.
struct CaptureWindow {
    std::int64_t from = std::numeric_limits<std::int64_t>::min();
    std::int64_t until = std::numeric_limits<std::int64_t>::max();
};

using TakeWriterFactory =
    std::function<std::unique_ptr<TakeWriter>(const std::filesystem::path& file, int channels, std::int64_t sampleRate)>;

// The ring a take at `sampleRate` gets unless told otherwise: 5 s, the stall of
// the writer it rides out (the ring rounds it up to a power of two). 2^18 frames
// when the rate is not known (0 or less).
std::size_t defaultRingFrames(std::int64_t sampleRate) noexcept;

class Recorder {
public:
    struct Options {
        // 0: not set. PlaybackEngine then takes defaultRingFrames(session rate)
        // for its capture bank; a Recorder on its own takes 2^18 frames.
        std::size_t ringFrames = 0;
        std::chrono::milliseconds checkpointInterval{500};
        bool writerThread = true;  // tests may drain by hand with drain()
        // false: drain() flushes inline and returns with the frames durable
        // (tests, with writerThread false).
        bool flushThread = true;
        // What the checkpoint period is measured with; empty is steady_clock.
        std::function<std::chrono::steady_clock::time_point()> clock;
        // Captures at most this many frames per take (mid-block if needed);
        // negative: no cap.
        std::int64_t maxFrames = -1;
        // Makes each take's writer; empty is a WavStreamWriter.
        TakeWriterFactory writerFactory;
        // The size limit and the wall clock of those WavStreamWriters.
        media::WavStreamWriter::Options file;
    };

    struct Result {
        std::filesystem::path file;
        std::int64_t frames = 0;
        std::int64_t startPosition = 0;  // timeline sample of the first frame
        // Blocks not captured because of an overflow (an error): the block that
        // did not fit and every later one. The take ends before the first.
        std::uint64_t overflows = 0;
        // disk when the writer failed, else overflow when a block did not fit,
        // else stop.
        EndedBy endedBy = EndedBy::stop;
    };

    static constexpr std::int64_t kNoStart = std::numeric_limits<std::int64_t>::min();

    Recorder(int channels, Options options);
    ~Recorder();
    Recorder(const Recorder&) = delete;
    Recorder& operator=(const Recorder&) = delete;

    int channels() const noexcept { return channels_; }
    // The ring's capacity: the frames it was asked for, rounded up to a power of two.
    std::size_t ringFrames() const noexcept { return ring_.capacity(); }

    // Control side. onStart runs on the writer side before the first write; if
    // it throws, the take ends as disk with nothing written. onCheckpoint runs
    // on the flush thread (on the writer side without one) after each checkpoint
    // has been flushed, with the frames that flush made durable (an exception of
    // its own is ignored), so it can run at the same time as onStart; stop()
    // reports its final checkpoint too (on the calling thread, after both
    // threads have ended). takeChannels (0: all) records the first that many
    // channels of each captured block, and `window` the stamps it keeps.
    // `recordOffset` is what the owner takes off a stamp to place the take: the
    // file's time reference is startPosition - recordOffset, 0 when negative, and
    // its place in `loop` for a take of a loop recording, whose stamps run on over
    // the wraps.
    void start(const std::filesystem::path& file, std::int64_t sampleRate,
               std::function<void(std::int64_t startPosition)> onStart = {},
               std::function<void(std::int64_t durableFrames)> onCheckpoint = {}, int takeChannels = 0,
               CaptureWindow window = {}, std::int64_t recordOffset = 0, std::optional<CaptureLoop> loop = {});

    // Control side. Stops capturing, waits until the audio thread has left
    // capture() (at most one block), writes the rest, waits for a flush in
    // progress and closes the file. A writer failure on the way is the result's
    // endedBy, never an exception.
    Result stop();

    bool recording() const noexcept { return armed_.load(std::memory_order_acquire); }

    // Any thread: the take has reached Options::maxFrames.
    bool captureComplete() const noexcept {
        return options_.maxFrames >= 0 && captured_.load(std::memory_order_acquire) >= options_.maxFrames;
    }

    // Any thread: a block did not fit in the ring, so the take has ended.
    bool overflowed() const noexcept { return overflows_.load(std::memory_order_acquire) > 0; }

    // Any thread: the writer failed (or onStart threw), so the take has ended.
    bool diskFailed() const noexcept { return diskFailed_.load(std::memory_order_acquire); }

    // Any thread: a block reached the capture window's end, so the take has ended.
    bool windowPassed() const noexcept { return windowPassed_.load(std::memory_order_acquire); }

    // Any thread: the audio thread captures nothing more for this take.
    bool captureEnded() const noexcept {
        return captureComplete() || overflowed() || diskFailed() || windowPassed();
    }

    // Any thread: the window of the current (or last) take; the default before any.
    std::int64_t captureFrom() const noexcept { return windowFrom_.load(std::memory_order_acquire); }
    std::int64_t captureUntil() const noexcept { return windowUntil_.load(std::memory_order_acquire); }

    // Any thread: the timeline position of the take's first frame (kNoStart
    // until captured), the frames the last completed flush made durable, and
    // the blocks lost to an overflow.
    std::int64_t startPosition() const noexcept { return startPosition_.load(std::memory_order_acquire); }
    std::int64_t durableFrames() const noexcept { return durableFrames_.load(std::memory_order_acquire); }
    std::uint64_t overflows() const noexcept { return overflows_.load(std::memory_order_acquire); }

    // Writer side, for tests (and owners) that run without the writer thread.
    // Never throws: a writer failure ends the take as disk.
    void drain() noexcept;

    // Control side, for tests: blocks until the flush drain() asked for, if any,
    // is done and reported.
    void waitForFlush();

    // Audio thread: called once per device block, before the graph runs.
    void capture(const host::AudioBufferView& input, std::int64_t timelinePosition, bool playing) noexcept;

private:
    void writerLoop();
    void appendRing();
    void checkpointIfDue();
    void flushLoop();
    void flush(std::int64_t named) noexcept;
    void stopFlushThread();
    void fail() noexcept;
    std::chrono::steady_clock::time_point now() const;

    int channels_;
    int takeChannels_;
    std::int64_t recordOffset_ = 0;
    std::optional<CaptureLoop> loop_;
    Options options_;
    FrameRing ring_;
    std::unique_ptr<TakeWriter> writer_;
    std::function<void(std::int64_t)> onStart_;
    std::function<void(std::int64_t)> onCheckpoint_;
    bool startReported_ = false;
    std::filesystem::path file_;
    std::chrono::steady_clock::time_point lastCheckpoint_{};  // the last one handed to a flush
    std::chrono::steady_clock::time_point lastHeader_{};      // the last header rewrite
    std::vector<std::vector<float>> scratch_;
    std::vector<float*> scratchPointers_;
    std::vector<float*> slicePointers_;  // audio thread: a captured block from an offset
    std::thread thread_;

    // Between the writer side and the flush thread; the audio thread never
    // touches these.
    std::thread flushThread_;
    std::mutex flushMutex_;
    std::condition_variable flushChanged_;
    bool flushPending_ = false;  // asked for, not yet done
    bool flushStop_ = false;
    std::int64_t flushFrames_ = 0;  // what the header named when the pending flush was asked for

    std::atomic<bool> armed_{false};
    std::atomic<bool> inCapture_{false};
    std::atomic<bool> writerRunning_{false};
    std::atomic<std::int64_t> startPosition_{kNoStart};
    std::atomic<std::uint64_t> overflows_{0};
    std::atomic<std::int64_t> captured_{0};  // frames written to the ring this take
    std::atomic<std::int64_t> durableFrames_{0};
    std::atomic<bool> diskFailed_{false};
    std::atomic<std::int64_t> windowFrom_{CaptureWindow{}.from};
    std::atomic<std::int64_t> windowUntil_{CaptureWindow{}.until};
    std::atomic<bool> windowPassed_{false};
};

}  // namespace siann::realtime

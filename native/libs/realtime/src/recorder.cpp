#include "siann/realtime/recorder.hpp"

#include <algorithm>
#include <stdexcept>

namespace siann::realtime {

namespace {

constexpr std::size_t kChunk = 4'096;
constexpr std::size_t kRingWithoutRate = std::size_t{1} << 18;
constexpr std::int64_t kRingSeconds = 5;

// The default take writer: the WAV file of the take.
class WavTakeWriter final : public TakeWriter {
public:
    WavTakeWriter(const std::filesystem::path& file, int channels, std::int64_t sampleRate,
                  const media::WavStreamWriter::Options& options)
        : writer_(file, channels, sampleRate, options) {}
    void setTimeReference(std::int64_t samples) override { writer_.setTimeReference(samples); }
    void append(const host::AudioBufferView& source, int frames) override { writer_.append(source, frames); }
    std::int64_t checkpoint() override { return writer_.writeHeader(); }
    void flush() override { writer_.sync(); }
    void close() override { writer_.close(); }
    std::int64_t frames() const noexcept override { return writer_.frames(); }

private:
    media::WavStreamWriter writer_;
};

}  // namespace

std::string_view endedByName(EndedBy endedBy) noexcept {
    switch (endedBy) {
        case EndedBy::overflow: return "overflow";
        case EndedBy::disk: return "disk";
        case EndedBy::device: return "device";
        case EndedBy::stop: break;
    }
    return "stop";
}

std::size_t defaultRingFrames(std::int64_t sampleRate) noexcept {
    return sampleRate > 0 ? static_cast<std::size_t>(kRingSeconds * sampleRate) : kRingWithoutRate;
}

Recorder::Recorder(int channels, Options options)
    : channels_(channels),
      takeChannels_(channels),
      options_(std::move(options)),
      ring_(channels, options_.ringFrames > 0 ? options_.ringFrames : kRingWithoutRate) {
    scratch_.assign(static_cast<std::size_t>(channels), std::vector<float>(kChunk, 0.0f));
    for (auto& c : scratch_) {
        scratchPointers_.push_back(c.data());
    }
    slicePointers_.assign(static_cast<std::size_t>(channels), nullptr);
}

Recorder::~Recorder() {
    if (writer_) {
        try {
            stop();
        } catch (...) {
        }
    }
}

void Recorder::start(const std::filesystem::path& file, std::int64_t sampleRate,
                     std::function<void(std::int64_t)> onStart, std::function<void(std::int64_t)> onCheckpoint,
                     int takeChannels, CaptureWindow window, std::int64_t recordOffset,
                     std::optional<CaptureLoop> loop) {
    if (writer_) {
        throw std::logic_error("the recorder is already recording");
    }
    if (takeChannels < 0 || takeChannels > channels_) {
        throw std::invalid_argument("a take records at most the recorder's channels");
    }
    takeChannels_ = takeChannels == 0 ? channels_ : takeChannels;
    writer_ = options_.writerFactory ? options_.writerFactory(file, takeChannels_, sampleRate)
                                     : std::make_unique<WavTakeWriter>(file, takeChannels_, sampleRate, options_.file);
    if (!writer_) {
        throw std::logic_error("the take writer factory made no writer");
    }
    file_ = file;
    onStart_ = std::move(onStart);
    onCheckpoint_ = std::move(onCheckpoint);
    startReported_ = false;
    recordOffset_ = recordOffset;
    loop_ = loop;
    ring_.reset();  // the audio thread is not capturing: armed_ is false
    startPosition_.store(kNoStart, std::memory_order_relaxed);
    overflows_.store(0, std::memory_order_relaxed);
    captured_.store(0, std::memory_order_relaxed);
    durableFrames_.store(0, std::memory_order_relaxed);
    diskFailed_.store(false, std::memory_order_relaxed);
    windowFrom_.store(window.from, std::memory_order_relaxed);
    windowUntil_.store(window.until, std::memory_order_relaxed);
    windowPassed_.store(false, std::memory_order_relaxed);
    lastCheckpoint_ = now();
    lastHeader_ = lastCheckpoint_;
    if (options_.flushThread) {
        flushStop_ = false;  // no flush thread runs yet
        flushThread_ = std::thread([this] { flushLoop(); });
    }
    if (options_.writerThread) {
        writerRunning_.store(true, std::memory_order_release);
        thread_ = std::thread([this] { writerLoop(); });
    }
    armed_.store(true, std::memory_order_release);
}

Recorder::Result Recorder::stop() {
    if (!writer_) {
        throw std::logic_error("the recorder is not recording");
    }
    // Sequentially consistent on both sides (store then load), so either the
    // audio thread sees armed_ false or this loop sees it inside capture().
    armed_.store(false);
    while (inCapture_.load()) {
        std::this_thread::yield();  // bounded by one device block
    }
    writerRunning_.store(false, std::memory_order_release);
    if (thread_.joinable()) {
        thread_.join();
    }
    if (!diskFailed()) {
        try {
            appendRing();  // close() makes it durable
        } catch (...) {
            fail();
        }
    }
    stopFlushThread();
    if (!diskFailed()) {
        try {
            writer_->close();
            durableFrames_.store(writer_->frames(), std::memory_order_release);
        } catch (...) {
            fail();
        }
    } else {
        try {
            writer_->close();  // what was written gets a header if it can
        } catch (...) {
        }
    }
    const std::uint64_t lost = overflows_.load(std::memory_order_relaxed);
    Result result{file_, writer_->frames(), startPosition_.load(std::memory_order_acquire), lost,
                  diskFailed() ? EndedBy::disk : lost > 0 ? EndedBy::overflow : EndedBy::stop};
    if (result.startPosition == kNoStart) {
        result.startPosition = 0;
    }
    writer_.reset();
    std::function<void(std::int64_t)> onCheckpoint = std::move(onCheckpoint_);
    onStart_ = nullptr;
    onCheckpoint_ = nullptr;
    if (onCheckpoint && result.endedBy != EndedBy::disk) {
        try {
            onCheckpoint(result.frames);  // close() checkpointed every frame
        } catch (...) {
        }
    }
    return result;
}

void Recorder::fail() noexcept {
    diskFailed_.store(true, std::memory_order_release);
}

void Recorder::drain() noexcept {
    if (!writer_ || diskFailed()) {
        return;  // after a failure nothing more is written; the take has ended
    }
    try {
        appendRing();
        checkpointIfDue();
    } catch (...) {
        fail();
    }
}

void Recorder::appendRing() {
    for (;;) {
        const std::size_t available = ring_.readable();
        if (available == 0) {
            break;
        }
        if (!startReported_) {
            // Data in the ring means the start is known (stored before the data).
            const std::int64_t start = startPosition_.load(std::memory_order_acquire);
            if (onStart_) {
                onStart_(start);
            }
            const std::int64_t lands = start - recordOffset_;
            writer_->setTimeReference(std::max<std::int64_t>(loop_ ? loop_->placeAt(lands) : lands, 0));
            startReported_ = true;
        }
        const std::size_t n = std::min(available, kChunk);
        const host::AudioBufferView view{scratchPointers_.data(), takeChannels_, static_cast<int>(n)};
        ring_.read(view, 0, n);
        writer_->append(view, static_cast<int>(n));
    }
}

void Recorder::checkpointIfDue() {
    const auto at = now();
    bool flushing = false;
    if (options_.flushThread) {
        const std::lock_guard lock(flushMutex_);
        flushing = flushPending_;
    }
    if (flushing) {
        // Only the header follows the take meanwhile; the next flush is asked for
        // as soon as this one is done and its period has passed.
        if (at - lastHeader_ >= options_.checkpointInterval) {
            writer_->checkpoint();
            lastHeader_ = at;
        }
        return;
    }
    if (at - lastCheckpoint_ < options_.checkpointInterval) {
        return;
    }
    const std::int64_t named = writer_->checkpoint();
    lastCheckpoint_ = at;
    lastHeader_ = at;
    if (!options_.flushThread) {
        flush(named);
        return;
    }
    {
        const std::lock_guard lock(flushMutex_);
        flushFrames_ = named;
        flushPending_ = true;
    }
    flushChanged_.notify_all();
}

void Recorder::flush(std::int64_t named) noexcept {
    try {
        writer_->flush();
    } catch (...) {
        fail();
        return;
    }
    durableFrames_.store(named, std::memory_order_release);
    if (onCheckpoint_) {
        try {
            onCheckpoint_(named);
        } catch (...) {
            // The owner's report (a ready file, say) is retried at the next
            // checkpoint; it never ends the take.
        }
    }
}

void Recorder::flushLoop() {
    std::unique_lock lock(flushMutex_);
    for (;;) {
        flushChanged_.wait(lock, [this] { return flushPending_ || flushStop_; });
        if (!flushPending_) {
            return;
        }
        const std::int64_t named = flushFrames_;
        lock.unlock();
        flush(named);
        lock.lock();
        flushPending_ = false;
        flushChanged_.notify_all();
    }
}

void Recorder::waitForFlush() {
    std::unique_lock lock(flushMutex_);
    flushChanged_.wait(lock, [this] { return !flushPending_; });
}

void Recorder::stopFlushThread() {
    {
        const std::lock_guard lock(flushMutex_);
        flushStop_ = true;
    }
    flushChanged_.notify_all();
    if (flushThread_.joinable()) {
        flushThread_.join();
    }
}

std::chrono::steady_clock::time_point Recorder::now() const {
    return options_.clock ? options_.clock() : std::chrono::steady_clock::now();
}

void Recorder::writerLoop() {
    while (writerRunning_.load(std::memory_order_acquire)) {
        drain();
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
}

void Recorder::capture(const host::AudioBufferView& input, std::int64_t timelinePosition, bool playing) noexcept {
    inCapture_.store(true);
    if (armed_.load() && playing && input.frames > 0 && !diskFailed_.load(std::memory_order_acquire) &&
        !windowPassed_.load(std::memory_order_relaxed)) {
        // The block's part inside the capture window, [first, end) in its frames.
        const std::int64_t from = windowFrom_.load(std::memory_order_relaxed);
        const std::int64_t until = windowUntil_.load(std::memory_order_relaxed);
        const std::int64_t blockEnd = timelinePosition + input.frames;
        const std::int64_t first = from > timelinePosition ? std::min<std::int64_t>(from - timelinePosition, input.frames) : 0;
        const std::int64_t end = until < blockEnd ? std::max<std::int64_t>(until - timelinePosition, 0) : input.frames;
        std::int64_t frames = end - first;
        if (options_.maxFrames >= 0) {
            // Only this thread writes captured_ while armed.
            frames = std::min(frames, options_.maxFrames - captured_.load(std::memory_order_relaxed));
        }
        if (frames > 0) {
            if (startPosition_.load(std::memory_order_relaxed) == kNoStart) {
                startPosition_.store(timelinePosition + first, std::memory_order_release);
            }
            const auto n = static_cast<std::size_t>(frames);
            // Reported, never a block. After the first block that did not fit the
            // take has ended: writing later blocks would leave a hole in it.
            if (overflows_.load(std::memory_order_relaxed) > 0 || ring_.writable() < n) {
                overflows_.fetch_add(1, std::memory_order_release);
            } else if (first == 0) {
                ring_.write(input, n);
                captured_.fetch_add(frames, std::memory_order_release);
            } else {
                const int channels = std::min(input.channelCount, static_cast<int>(slicePointers_.size()));
                for (int c = 0; c < channels; ++c) {
                    slicePointers_[static_cast<std::size_t>(c)] = input.channels[c] + first;
                }
                ring_.write(host::AudioBufferView{slicePointers_.data(), channels, static_cast<int>(frames)}, n);
                captured_.fetch_add(frames, std::memory_order_release);
            }
        }
        if (blockEnd >= until) {
            windowPassed_.store(true, std::memory_order_release);  // nothing later is kept
        }
    }
    inCapture_.store(false, std::memory_order_release);
}

}  // namespace siann::realtime

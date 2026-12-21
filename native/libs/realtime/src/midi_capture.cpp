#include "siann/realtime/midi_capture.hpp"

#include <algorithm>
#include <stdexcept>
#include <utility>

#include "siann/host/held_notes.hpp"

namespace siann::realtime {

namespace {

constexpr std::uint32_t kArmed = 1u << 31;

std::uint32_t pack(int port, int channel) noexcept {
    return kArmed | (static_cast<std::uint32_t>(port) & 0xFFFF) << 8 | (static_cast<std::uint32_t>(channel) & 0xFF);
}

// The default sink: the take's event file.
class FileSink final : public MidiTakeSink {
public:
    explicit FileSink(std::filesystem::path file) : file_(std::move(file)) { media::createMidiTakeFile(file_); }
    void append(std::span<const media::MidiTakeRecord> records) override {
        media::appendMidiTakeRecords(file_, records);
    }

private:
    std::filesystem::path file_;
};

}  // namespace

// ---- MidiRecorder ----------------------------------------------------------------

MidiRecorder::MidiRecorder(Options options) : options_(std::move(options)), outbox_(options_.outboxEvents) {}

MidiRecorder::~MidiRecorder() {
    if (sink_) {
        stop();
    }
}

void MidiRecorder::start(const std::filesystem::path& file, std::function<void(std::int64_t)> onStart,
                         std::function<void(std::int64_t)> onCheckpoint, CaptureWindow window) {
    if (sink_) {
        throw std::logic_error("the MIDI recorder is already recording");
    }
    std::unique_ptr<MidiTakeSink> sink = options_.sinkFactory ? options_.sinkFactory(file) : std::make_unique<FileSink>(file);
    if (!sink) {
        throw std::logic_error("the MIDI take sink factory made no sink");
    }
    sink_ = std::move(sink);
    file_ = file;
    onStart_ = std::move(onStart);
    onCheckpoint_ = std::move(onCheckpoint);
    startReported_ = false;
    // The audio thread is not capturing (armed_ is false) and no writer runs: this
    // thread may empty the outbox as its consumer.
    MidiTakeEvent stale;
    while (outbox_.pop(stale)) {
    }
    pending_.clear();
    collectedUntil_ = kNoStart;
    writtenUntil_ = kNoStart;
    written_ = 0;
    startPosition_.store(kNoStart, std::memory_order_relaxed);
    capturedUntil_.store(kNoStart, std::memory_order_relaxed);
    durablePosition_.store(kNoStart, std::memory_order_relaxed);
    overflows_.store(0, std::memory_order_relaxed);
    diskFailed_.store(false, std::memory_order_relaxed);
    windowFrom_.store(window.from, std::memory_order_relaxed);
    windowUntil_.store(window.until, std::memory_order_relaxed);
    windowPassed_.store(false, std::memory_order_relaxed);
    lastCheckpoint_ = now();
    if (options_.writerThread) {
        writerRunning_.store(true, std::memory_order_release);
        thread_ = std::thread([this] { writerLoop(); });
    }
    armed_.store(true, std::memory_order_release);
}

MidiRecorder::Result MidiRecorder::stop() {
    if (!sink_) {
        throw std::logic_error("the MIDI recorder is not recording");
    }
    // Sequentially consistent on both sides (store then load), so either the audio
    // thread sees armed_ false or this loop sees it inside capture().
    armed_.store(false);
    while (inCapture_.load()) {
        std::this_thread::yield();  // bounded by one span
    }
    writerRunning_.store(false, std::memory_order_release);
    if (thread_.joinable()) {
        thread_.join();
    }
    if (!diskFailed()) {
        collect();
        write();
    }
    Result result;
    result.file = file_;
    result.startPosition = startPosition_.load(std::memory_order_acquire);
    result.endPosition = capturedUntil_.load(std::memory_order_acquire);
    result.events = written_;
    result.overflows = overflows_.load(std::memory_order_acquire);
    result.endedBy = diskFailed() ? EndedBy::disk : EndedBy::stop;
    sink_.reset();
    onStart_ = nullptr;
    onCheckpoint_ = nullptr;
    pending_.clear();
    return result;
}

void MidiRecorder::fail() noexcept {
    diskFailed_.store(true, std::memory_order_release);
}

void MidiRecorder::drain() noexcept {
    if (!sink_ || diskFailed()) {
        return;  // after a failure nothing more is written; the take has ended
    }
    collect();
    const auto at = now();
    if (at - lastCheckpoint_ >= options_.checkpointInterval) {
        lastCheckpoint_ = at;
        write();
    }
}

// The stamp first, then the outbox: every event captured before that stamp was
// pushed before it was stored, so it is collected with it.
void MidiRecorder::collect() noexcept {
    const std::int64_t until = capturedUntil_.load(std::memory_order_acquire);
    MidiTakeEvent event;
    while (outbox_.pop(event)) {
        try {
            pending_.push_back(media::MidiTakeRecord{media::MidiTakeRecordKind::event, event.status, event.data1,
                                                     event.data2, event.stamp});
        } catch (...) {
            fail();  // no memory for the take's events: it ends as a write failure would
            return;
        }
    }
    if (until != kNoStart) {
        collectedUntil_ = until;
    }
}

// The collected events, then a position record of the stamp they are complete up
// to, in one durable append.
void MidiRecorder::write() noexcept {
    if (diskFailed() || collectedUntil_ == kNoStart || (pending_.empty() && collectedUntil_ == writtenUntil_)) {
        return;  // nothing captured yet, or nothing new
    }
    try {
        if (!startReported_) {
            if (onStart_) {
                onStart_(startPosition_.load(std::memory_order_acquire));
            }
            startReported_ = true;
        }
        pending_.push_back(media::MidiTakeRecord{media::MidiTakeRecordKind::position, 0, 0, 0, collectedUntil_});
        sink_->append(pending_);
    } catch (...) {
        fail();
        return;
    }
    written_ += pending_.size() - 1;
    pending_.clear();
    writtenUntil_ = collectedUntil_;
    durablePosition_.store(writtenUntil_, std::memory_order_release);
    if (onCheckpoint_) {
        try {
            onCheckpoint_(writtenUntil_);
        } catch (...) {
            // The owner's report never ends the take.
        }
    }
}

std::chrono::steady_clock::time_point MidiRecorder::now() const {
    return options_.clock ? options_.clock() : std::chrono::steady_clock::now();
}

void MidiRecorder::writerLoop() {
    while (writerRunning_.load(std::memory_order_acquire)) {
        drain();
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
}

void MidiRecorder::capture(host::EventList events, std::int64_t stamp, int frames, int channel, bool playing) noexcept {
    inCapture_.store(true);
    if (armed_.load() && playing && frames > 0 && !diskFailed_.load(std::memory_order_acquire) &&
        !windowPassed_.load(std::memory_order_relaxed)) {
        const std::int64_t from = windowFrom_.load(std::memory_order_relaxed);
        const std::int64_t until = windowUntil_.load(std::memory_order_relaxed);
        const std::int64_t end = stamp + frames;
        if (stamp >= until) {
            windowPassed_.store(true, std::memory_order_release);
        } else if (end > from) {
            // The span's part inside the window, [first, last) in stamps.
            const std::int64_t first = std::max(stamp, from);
            const std::int64_t last = std::min(end, until);
            if (startPosition_.load(std::memory_order_relaxed) == kNoStart) {
                startPosition_.store(first, std::memory_order_release);
            }
            for (const host::BlockEvent& event : events) {
                if (event.kind != host::BlockEventKind::midi) {
                    continue;
                }
                const std::int64_t at = stamp + event.sampleOffset;
                const std::uint8_t status = host::midiStatus(event);
                if (at < first || at >= last || status < 0x80 || status >= 0xF0 ||
                    (channel != 0 && (status & 0x0F) + 1 != channel)) {
                    continue;
                }
                if (!outbox_.push(MidiTakeEvent{at, status, host::midiData1(event), host::midiData2(event)})) {
                    overflows_.fetch_add(1, std::memory_order_release);  // dropped and counted; the take goes on
                }
            }
            capturedUntil_.store(last, std::memory_order_release);
            if (end >= until) {
                windowPassed_.store(true, std::memory_order_release);
            }
        }
    }
    inCapture_.store(false);
}

// ---- MidiCaptureBank -------------------------------------------------------------

MidiCaptureBank::MidiCaptureBank(const MidiCaptureOptions& options) {
    slots_.reserve(options.slots);
    for (std::size_t i = 0; i < options.slots; ++i) {
        slots_.push_back(std::make_unique<Slot>(options.recorder));
    }
}

void MidiCaptureBank::arm(std::size_t slot, int port, int channel) noexcept {
    if (slot >= slots_.size() || port < 0 || port >= graph::MidiInputBlock::kPorts || channel < 0 || channel > 16) {
        return;
    }
    slots_[slot]->map.store(pack(port, channel), std::memory_order_release);
}

void MidiCaptureBank::disarm(std::size_t slot) noexcept {
    if (slot < slots_.size()) {
        slots_[slot]->map.store(0, std::memory_order_release);
    }
}

bool MidiCaptureBank::armed(std::size_t slot) const noexcept {
    return slot < slots_.size() && (slots_[slot]->map.load(std::memory_order_acquire) & kArmed) != 0;
}

void MidiCaptureBank::bindMonitorGate(std::size_t slot, graph::MonitorGate* gate) noexcept {
    if (slot < slots_.size()) {
        slots_[slot]->gate.store(gate, std::memory_order_release);
    }
}

void MidiCaptureBank::holdCapture(std::size_t slot, bool held) noexcept {
    if (slot < slots_.size()) {
        slots_[slot]->captureHold.store(held, std::memory_order_release);
    }
}

void MidiCaptureBank::monitorFrom(std::size_t slot, std::int64_t from) noexcept {
    if (slot < slots_.size()) {
        slots_[slot]->monitorFrom.store(from, std::memory_order_release);
    }
}

void MidiCaptureBank::process(const graph::MidiInputBlock* input, std::int64_t stamp, int frames, bool playing,
                              bool looping) noexcept {
    for (const std::unique_ptr<Slot>& owned : slots_) {
        Slot& slot = *owned;
        const std::uint32_t map = slot.map.load(std::memory_order_acquire);
        if ((map & kArmed) == 0) {
            continue;
        }
        const int port = static_cast<int>((map >> 8) & 0xFFFF);
        const int channel = static_cast<int>(map & 0xFF);
        MidiRecorder& recorder = slot.recorder;
        if (graph::MonitorGate* gate = slot.gate.load(std::memory_order_acquire)) {
            // As an audio slot writes it (CaptureBank::process): the window first.
            const bool begun = looping && recorder.startPosition() != MidiRecorder::kNoStart;
            const std::int64_t monitorFrom = slot.monitorFrom.load(std::memory_order_acquire);
            const std::int64_t from = monitorFrom == kMonitorFollows ? recorder.captureFrom() : monitorFrom;
            gate->captureFrom.store(begun ? CaptureWindow{}.from : from, std::memory_order_relaxed);
            gate->captureUntil.store(recorder.captureUntil(), std::memory_order_relaxed);
            const bool capturing = slot.captureHold.load(std::memory_order_acquire)
                                       ? !recorder.windowPassed()
                                       : recorder.recording() && !recorder.captureEnded();
            gate->capturing.store(playing && capturing, std::memory_order_release);
        }
        const host::EventList events =
            input != nullptr ? input->ports[static_cast<std::size_t>(port)] : host::EventList{};
        recorder.capture(events, stamp, frames, channel, playing);
    }
}

bool MidiCaptureBank::anyRecording() const noexcept {
    return std::any_of(slots_.begin(), slots_.end(),
                       [](const std::unique_ptr<Slot>& slot) { return slot->recorder.recording(); });
}

}  // namespace siann::realtime

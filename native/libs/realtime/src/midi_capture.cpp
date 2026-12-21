#include "siann/realtime/midi_capture.hpp"

namespace siann::realtime {

MidiRecorder::MidiRecorder(Options options) : options_(std::move(options)), outbox_(options_.outboxEvents) {}

MidiRecorder::~MidiRecorder() = default;

void MidiRecorder::start(const std::filesystem::path& file, std::function<void(std::int64_t)>,
                         std::function<void(std::int64_t)>, CaptureWindow) {
    file_ = file;
}

MidiRecorder::Result MidiRecorder::stop() {
    return {};
}

void MidiRecorder::drain() noexcept {}

void MidiRecorder::capture(host::EventList, std::int64_t, int, int, bool) noexcept {}

void MidiRecorder::writerLoop() {}
void MidiRecorder::collect() noexcept {}
void MidiRecorder::write(bool) noexcept {}
void MidiRecorder::fail() noexcept {}
std::chrono::steady_clock::time_point MidiRecorder::now() const {
    return std::chrono::steady_clock::now();
}

MidiCaptureBank::MidiCaptureBank(const MidiCaptureOptions& options) {
    for (std::size_t i = 0; i < options.slots; ++i) {
        slots_.push_back(std::make_unique<Slot>(options.recorder));
    }
}

void MidiCaptureBank::arm(std::size_t, int, int) noexcept {}
void MidiCaptureBank::disarm(std::size_t) noexcept {}
bool MidiCaptureBank::armed(std::size_t) const noexcept {
    return false;
}
void MidiCaptureBank::bindMonitorGate(std::size_t, graph::MonitorGate*) noexcept {}
void MidiCaptureBank::holdCapture(std::size_t, bool) noexcept {}
void MidiCaptureBank::process(const graph::MidiInputBlock*, std::int64_t, int, bool, bool) noexcept {}
bool MidiCaptureBank::anyRecording() const noexcept {
    return false;
}

}  // namespace siann::realtime

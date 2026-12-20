#pragma once

// The capture bank (m5b-engine-record; spec, "Recording"): a fixed number of
// preallocated slots the graph driver feeds with every input block. A slot is a
// Recorder of up to two channels, a channel map {port, channels} into the
// device input and an armed flag, packed into one atomic so the audio thread
// reads a consistent map with one load. Arming, disarming and starting a slot's
// recorder are control-side calls that are legal while the device runs: the
// audio thread allocates nothing, takes no lock and never blocks here.
//
// Every block, each armed slot is metered (peak and RMS per channel, written to
// atomics the meter publisher reads), whether the transport plays or not, and
// its recorder is handed the slot's channels (it keeps them only while it
// records and the transport plays). A map that reaches past the device's input
// channels is skipped.
//
// Monitoring (m5b-engine-monitoring): a slot can be bound to a track's monitor
// gate; every block the bank writes the gate's `capturing` (the slot's recorder
// records, the transport plays and the map reaches the input) and, beside it, the
// recorder's capture window (m5b-engine-punch-count-in), so auto monitoring
// follows the capture to the frame it starts and ends at. A held slot
// (holdCapture) stays `capturing` over an overflow and the restart of the take
// that follows it. The gate's `armed` is the engine host's.

#include <array>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <vector>

#include "siann/graph/nodes.hpp"
#include "siann/host/buffer.hpp"
#include "siann/realtime/recorder.hpp"

namespace siann::realtime {

// An input meter of a slot: the peak and RMS per channel (meter(): the last
// metered block's; takeMeter(): the peak is the loudest since the previous
// takeMeter), and how many blocks were metered since the bank was built.
struct InputMeterReading {
    int channels = 0;
    std::array<float, 2> peak{};
    std::array<float, 2> rms{};
    std::uint64_t blocks = 0;
};

// At namespace scope so GCC sees the default member initializers when traits
// are checked inside GraphDriver::Options.
struct CaptureOptions {
    std::size_t slots = 0;  // 0: no bank
    Recorder::Options recorder{};
};

class CaptureBank {
public:
    static constexpr int kMaxChannels = 2;

    explicit CaptureBank(const CaptureOptions& options);
    CaptureBank(const CaptureBank&) = delete;
    CaptureBank& operator=(const CaptureBank&) = delete;

    std::size_t size() const noexcept { return slots_.size(); }

    // Control side, any time. channels is 1 or 2, port non-negative.
    void arm(std::size_t slot, int port, int channels) noexcept;
    void disarm(std::size_t slot) noexcept;
    bool armed(std::size_t slot) const noexcept;
    Recorder& recorder(std::size_t slot) noexcept { return slots_[slot]->recorder; }
    InputMeterReading meter(std::size_t slot) const noexcept;
    // The meter publisher's read, once per frame: meter() with each channel's
    // peak the loudest of every block metered since the previous takeMeter of
    // the slot (and at least the last block's). The publisher ticks slower than
    // the device delivers blocks, so a transient shorter than a tick (a 10 ms
    // click of the count-in) would otherwise fall between two frames.
    InputMeterReading takeMeter(std::size_t slot) noexcept;
    // Control side, any time: the gate this slot writes `capturing` into (nullptr:
    // none). The gate must outlive the binding.
    void bindMonitorGate(std::size_t slot, graph::MonitorGate* gate) noexcept;
    // Control side, any time: while held, the slot's gate counts as capturing
    // whenever the transport plays, up to the end of the recorder's capture window,
    // though its take overflowed or none runs (m6b-overflow-continue: between a take
    // an overflow ended and the next one on the same track).
    void holdCapture(std::size_t slot, bool held) noexcept;

    // Audio thread: one input block stamped with its timeline position; `looping`
    // while a loop recording runs, whose stamps run on over the wraps.
    void process(const host::AudioBufferView& input, std::int64_t timelinePosition, bool playing,
                 bool looping = false) noexcept;
    // Any thread: whether a slot's recorder captures or waits for its window.
    bool anyRecording() const noexcept;

private:
    struct Slot {
        explicit Slot(const Recorder::Options& options) : recorder(kMaxChannels, options) {}
        Recorder recorder;
        // kArmed | port << 8 | channels; 0 is disarmed.
        std::atomic<std::uint32_t> map{0};
        std::atomic<int> meterChannels{0};
        std::array<std::atomic<float>, kMaxChannels> peak{};
        std::array<std::atomic<float>, kMaxChannels> rms{};
        // The loudest peak since the last takeMeter (the audio thread raises
        // it, takeMeter swaps in 0).
        std::array<std::atomic<float>, kMaxChannels> held{};
        std::atomic<std::uint64_t> blocks{0};
        std::atomic<graph::MonitorGate*> gate{nullptr};
        std::atomic<bool> captureHold{false};  // holdCapture
    };

    std::vector<std::unique_ptr<Slot>> slots_;
};

}  // namespace siann::realtime

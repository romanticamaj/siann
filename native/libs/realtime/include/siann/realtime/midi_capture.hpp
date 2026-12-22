#pragma once

// MIDI takes on the audio thread (m6b-midi-record; architecture spec, "MIDI", MIDI
// recording, and "Queues", midiRecordOutbox). The graph driver hands its MIDI
// capture bank the MIDI input of every span it renders, stamped as the capture bank
// stamps a block of audio: the span's playhead, run on over the wraps of a loop
// recording. A slot is an armed {port, channel} in one atomic (channel 0: every
// channel), a MidiRecorder and the monitor gate of its track.
//
// A MidiRecorder keeps, while the transport plays and inside its capture window, the
// events of its slot, each stamped at the span's stamp plus its offset in the span,
// and pushes them to a preallocated SPSC outbox (8192 events). A full outbox drops
// the event and counts it as an overflow; the take goes on. After a span's events
// it stores the stamp it has captured up to. The audio thread allocates nothing,
// takes no lock and never blocks here.
//
// The take's writer (a thread, or whoever calls drain()) reads that stamp, then
// moves the outbox into memory, and every checkpoint interval appends the events and
// a position record of that stamp to the take's sink, which makes them durable
// (media::appendMidiTakeRecords unless the options say otherwise); onStart runs
// before the first record with the take's start stamp, so the manifest knows where
// the take starts before any event is on disk. A sink or onStart that throws ends
// the take as disk; the audio thread captures nothing more and nothing escapes.

#include <atomic>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <limits>
#include <memory>
#include <span>
#include <thread>
#include <vector>

#include "siann/graph/graph.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/host/buffer.hpp"
#include "siann/media/midi_take_file.hpp"
#include "siann/realtime/recorder.hpp"
#include "siann/rt/spsc_queue.hpp"

namespace siann::realtime {

// Where a MIDI take's records go: appended and made durable on each call. Used on
// the writer side only.
class MidiTakeSink {
public:
    virtual ~MidiTakeSink() = default;
    virtual void append(std::span<const media::MidiTakeRecord> records) = 0;
};

using MidiTakeSinkFactory = std::function<std::unique_ptr<MidiTakeSink>(const std::filesystem::path& file)>;

// One event of the outbox: its stamp and its message.
struct MidiTakeEvent {
    std::int64_t stamp = 0;
    std::uint8_t status = 0;
    std::uint8_t data1 = 0;
    std::uint8_t data2 = 0;
};

class MidiRecorder {
public:
    static constexpr std::size_t kDefaultOutboxEvents = 8'192;
    static constexpr std::int64_t kNoStart = std::numeric_limits<std::int64_t>::min();

    struct Options {
        std::size_t outboxEvents = kDefaultOutboxEvents;  // rounded up to a power of two
        std::chrono::milliseconds checkpointInterval{500};
        bool writerThread = true;  // tests may drain by hand with drain()
        // What the checkpoint period is measured with; empty is steady_clock.
        std::function<std::chrono::steady_clock::time_point()> clock;
        // Makes each take's sink; empty is a file sink (createMidiTakeFile when the
        // take starts, appendMidiTakeRecords at each checkpoint).
        MidiTakeSinkFactory sinkFactory;
    };

    struct Result {
        std::filesystem::path file;
        std::int64_t startPosition = kNoStart;  // the first captured span's stamp, the window's start at the earliest
        std::int64_t endPosition = kNoStart;    // the stamp captured up to
        std::uint64_t events = 0;               // written
        std::uint64_t overflows = 0;            // dropped by a full outbox
        EndedBy endedBy = EndedBy::stop;        // stop or disk
    };

    explicit MidiRecorder(Options options);
    ~MidiRecorder();
    MidiRecorder(const MidiRecorder&) = delete;
    MidiRecorder& operator=(const MidiRecorder&) = delete;

    // Control side. The sink is made here (for a file sink: the file, with its
    // header); if that throws, nothing starts and the exception escapes. onStart
    // runs on the writer side before the first record; onCheckpoint after each
    // durable append with the stamp its position record names.
    void start(const std::filesystem::path& file, std::function<void(std::int64_t startPosition)> onStart = {},
               std::function<void(std::int64_t durablePosition)> onCheckpoint = {}, CaptureWindow window = {});

    // Control side. Stops capturing, waits until the audio thread has left capture()
    // (at most one span), writes the rest and a last position record. A sink failure
    // on the way is the result's endedBy, never an exception.
    Result stop();

    bool recording() const noexcept { return armed_.load(std::memory_order_acquire); }
    // Any thread: the sink failed (or onStart threw), so the take has ended.
    bool diskFailed() const noexcept { return diskFailed_.load(std::memory_order_acquire); }
    // Any thread: a span reached the capture window's end, so the take has ended.
    bool windowPassed() const noexcept { return windowPassed_.load(std::memory_order_acquire); }
    // Any thread: the audio thread captures nothing more for this take. An overflow
    // does not end it.
    bool captureEnded() const noexcept { return diskFailed() || windowPassed(); }

    std::int64_t captureFrom() const noexcept { return windowFrom_.load(std::memory_order_acquire); }
    std::int64_t captureUntil() const noexcept { return windowUntil_.load(std::memory_order_acquire); }
    // Any thread: the take's start stamp (kNoStart until a span is captured), the
    // stamp captured up to, the stamp the last durable position record names
    // (kNoStart before one), the events dropped by a full outbox.
    std::int64_t startPosition() const noexcept { return startPosition_.load(std::memory_order_acquire); }
    std::int64_t capturedUntil() const noexcept { return capturedUntil_.load(std::memory_order_acquire); }
    std::int64_t durablePosition() const noexcept { return durablePosition_.load(std::memory_order_acquire); }
    std::uint64_t overflows() const noexcept { return overflows_.load(std::memory_order_acquire); }

    // Writer side, for tests (and owners) that run without the writer thread: moves
    // the outbox into memory and, when a checkpoint is due, writes. Never throws.
    void drain() noexcept;

    // Audio thread: one span's events of a port, stamped from `stamp`; `channel` 1
    // to 16 keeps that channel's, 0 every channel's.
    void capture(host::EventList events, std::int64_t stamp, int frames, int channel, bool playing) noexcept;

private:
    void writerLoop();
    void collect() noexcept;
    void write() noexcept;
    void fail() noexcept;
    std::chrono::steady_clock::time_point now() const;

    Options options_;
    rt::SpscQueue<MidiTakeEvent> outbox_;
    std::unique_ptr<MidiTakeSink> sink_;
    std::function<void(std::int64_t)> onStart_;
    std::function<void(std::int64_t)> onCheckpoint_;
    bool startReported_ = false;
    std::filesystem::path file_;
    std::vector<media::MidiTakeRecord> pending_;  // writer side: collected, not yet written
    std::int64_t collectedUntil_ = kNoStart;      // writer side: the stamp `pending_` is complete up to
    std::int64_t writtenUntil_ = kNoStart;        // writer side: the last position record written
    std::uint64_t written_ = 0;
    std::chrono::steady_clock::time_point lastCheckpoint_{};
    std::thread thread_;

    std::atomic<bool> armed_{false};
    std::atomic<bool> inCapture_{false};
    std::atomic<bool> writerRunning_{false};
    std::atomic<std::int64_t> startPosition_{kNoStart};
    std::atomic<std::int64_t> capturedUntil_{kNoStart};
    std::atomic<std::int64_t> durablePosition_{kNoStart};
    std::atomic<std::uint64_t> overflows_{0};
    std::atomic<bool> diskFailed_{false};
    std::atomic<std::int64_t> windowFrom_{CaptureWindow{}.from};
    std::atomic<std::int64_t> windowUntil_{CaptureWindow{}.until};
    std::atomic<bool> windowPassed_{false};
};

// At namespace scope so GCC sees the default member initializers when traits are
// checked inside GraphDriver::Options.
struct MidiCaptureOptions {
    std::size_t slots = 0;  // 0: no bank
    MidiRecorder::Options recorder{};
};

class MidiCaptureBank {
public:
    static constexpr std::size_t kSlots = 16;  // what the engine host builds

    explicit MidiCaptureBank(const MidiCaptureOptions& options);
    MidiCaptureBank(const MidiCaptureBank&) = delete;
    MidiCaptureBank& operator=(const MidiCaptureBank&) = delete;

    std::size_t size() const noexcept { return slots_.size(); }

    // Control side, any time. port 0 to MidiInputBlock::kPorts - 1, channel 0 to 16.
    void arm(std::size_t slot, int port, int channel) noexcept;
    void disarm(std::size_t slot) noexcept;
    bool armed(std::size_t slot) const noexcept;
    MidiRecorder& recorder(std::size_t slot) noexcept { return slots_[slot]->recorder; }
    // Control side, any time: the gate this slot writes `capturing` and its window
    // into, as an audio slot does (nullptr: none), and whether it is held capturing
    // whenever the transport plays up to the window's end (CaptureBank::holdCapture).
    void bindMonitorGate(std::size_t slot, graph::MonitorGate* gate) noexcept;
    void holdCapture(std::size_t slot, bool held) noexcept;
    // Control side, before the slot's recorder starts: where the window the slot
    // writes into its gate starts, when that is not where its capture window does
    // (kMonitorFollows, what a slot starts with: the capture window's start). A MIDI
    // take's capture window always starts one MIDI record offset after R, and after a
    // punch-in or a pre-roll; thru does not wait for it, so the engine host opens the
    // gate's window from the take's first frame (spec, "MIDI recording", Thru across
    // the record start).
    static constexpr std::int64_t kMonitorFollows = std::numeric_limits<std::int64_t>::max();
    void monitorFrom(std::size_t slot, std::int64_t from) noexcept;

    // Audio thread: one rendered span's MIDI input (nullptr: none), stamped. Before
    // the span's events are captured each armed slot writes its gate.
    void process(const graph::MidiInputBlock* input, std::int64_t stamp, int frames, bool playing,
                 bool looping = false) noexcept;
    // Any thread: whether a slot's recorder captures or waits for its window.
    bool anyRecording() const noexcept;

private:
    struct Slot {
        explicit Slot(const MidiRecorder::Options& options) : recorder(options) {}
        MidiRecorder recorder;
        // kArmed | port << 8 | channel; 0 is disarmed.
        std::atomic<std::uint32_t> map{0};
        std::atomic<graph::MonitorGate*> gate{nullptr};
        std::atomic<bool> captureHold{false};
        std::atomic<std::int64_t> monitorFrom{kMonitorFollows};
    };

    std::vector<std::unique_ptr<Slot>> slots_;
};

}  // namespace siann::realtime

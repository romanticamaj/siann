#pragma once

// The graph driver (architecture spec, revision 3.1, "Graph ownership" and
// "Publishing and retiring graphs"). It decides who owns the live graph,
// publishes new graphs with duck-and-swap, keeps at most one structural
// transition in flight, and retires old graphs only after the audio thread
// acknowledges the swap.
//
// Control-side methods (publish, start, stop, poll and the transport calls)
// must be called from one non-realtime thread. process() runs on the audio
// thread inside the device callback and never allocates, locks or blocks.
//
// Latency changes (spec, "Latency model" and "State migration"): poll()
// drains the live graph's realtime outbox and answers a change itself with
// PreparedGraph::recompile(), published like any other graph. The recompiled
// graph shares the node instances and unchanged delay lines, keeps every slot
// (parameter changes for the original epoch still apply to it), and the
// transition ramps only the affected edges: they duck to zero in the old
// graph, stay at zero after the swap until the rebuilt delay lines are full
// (settleFrames()), then rise. Unaffected paths are untouched.
//
// When the recompile arrives while a rise is still running (the start-up or
// post-locate rise of the whole output, or the hold and rise after an earlier
// recompile), the swap ducks the whole output instead, but the affected edges
// are still held after it: the recompiled graph's own plus those the earlier
// hold still covers (their delay lines may still be filling), for whichever
// lasts longer. A recompile that fails (compensation limit) is flagged by
// latencyFault() until a later one succeeds.
//
// Any other publish (a structural edit) ducks the whole output, as does a
// locate ("ducks the master around the jump").
//
// Cycle (m5-ui-engine-loop-click, spec "Realtime data flow", "Cycle"): the
// transport arms a wrap {left, right, generation} through pushCycle() after the
// butler was asked to prepare `left` under that generation. When a block
// reaches `right` the audio thread renders up to it, moves the playhead to
// `left` as a locate of that generation (the streams claim the prepared slot)
// and renders the rest of the block from there: no duck, no flush. A playhead
// already at or past `right` plays on. The offline driver never cycles. A loop
// recording (setCaptureLoop, m6b-loop-takes) wraps at its own range instead, while
// its recorders capture on, stamped with unwrapped positions.
//
// Click (spec, "Click"): while playing, a metronome from the tempo table handed
// over with setClickTempo() is added to each rendered span after the graph's
// output (after the master meter, the duck and the loudness meter) and before
// device-side SRC.
//
// Count-in (m5b-engine-punch-count-in; spec, "Click"): a locate that carries a
// start and a CountIn holds the transport at its position for `beats` beats of
// click, beat k round(k x beatFrames) frames after the count-in starts (the
// first and every fourth accented), at the click's gain whether or not the
// metronome is on, added at the same tap. The transport then starts
// round(beats x beatFrames) frames after the count-in started: the callback is
// split there (input and output), rendered stopped before and playing after, so
// the playhead and the capture start mid-block. It is counted in rendered
// session frames, so through device-side SRC it is exact at the session rate. A
// pause covering its generation, a newer locate or a device stop ends it with
// the transport stopped. No allocation, lock or logging.
//
// Device-side SRC (spec, "Device-side SRC (M2)"): when the device opens at a
// rate other than the session rate (AudioDeviceConfig::sampleRate), the graph
// keeps running at the session rate in fixed blocks. Each step renders one
// block into a FIFO that holds exactly one block between steps (primed with
// silence) and feeds the oldest block to the output resampler; the device
// callback is filled from the resampler's output, carried over between
// callbacks. The output resampler is fed its lookahead in silence at start,
// so the output path delays the session by exactly srcOutputLatencyFrames.
// Device input goes through an input resampler to the recorder. Because the
// playhead runs up to one block further ahead than that latency, captured
// input is stamped with the playhead-equivalent position (the timeline
// position the output path reached for the matching device sample plus the
// reported SRC latency), which keeps the record offset exact.
//
// Monitoring (m5b-engine-monitoring; spec, "Latency model" and "Recording"):
// each callback's input reaches the graph in ProcessContext::input, aligned
// with the block it renders. On the direct path that is the callback's own
// input, so a monitored input leaves in the same callback. Through SRC the
// resampled input goes through a FIFO primed with srcMonitorFifoFrames of
// silence (enough for the steps to run ahead of the input resampler by up to
// one block and its lookahead) and each step takes one block from it; the
// FIFO's frames are part of the monitored round trip and nothing of the
// recorder's stamps. A live graph that monitors (PreparedGraph::monitors()) is
// processed while the transport is stopped too, with rolling false: the
// playhead does not move, its meters publish and the click stays off, except a
// count-in (spec, "Click"). A graph
// without one is not processed while stopped. Because such a graph is audible
// while stopped, a transport start raises only its sources' edges
// (PreparedGraph::startEdges()), not the whole output: the monitored input
// keeps its level across a play or record start.
//
// Write passes (m6a-write-passes; spec, "Automation", Write modes, items 6 and
// 9, and "Queues": passInbox, automationOutbox, laneInbox, laneRetire): the
// dispatcher opens, rebinds and closes table entries through pushPass(); while
// the transport rolls, each entry bound to the live graph (its epoch or its
// family's) captures its node parameter's value at its first block and on
// change, at blockStart - arrivalLatency(node), not below 0. A stop, a locate,
// a cycle wrap and a close end the entry's pass with the final value at its last
// frame and an end marker; the next rolling block of the entry starts the next
// pass. A stop wins over a locate that follows it: a pass that ends while the
// transport does not roll ends as stopped, after the values sent before. The
// outbox keeps two slots per open entry in reserve for the final value and the
// marker; a value that finds no room waits in the entry's pending slot (the
// newest wins, the others count as dropped), and a final value or marker that
// finds none (ends that came faster than the drains) waits in the entry, which
// starts no pass until they are sent. A device stop or loss ends the passes on
// the control side. swapLanes() hands the live graph new lane curves and the
// parameter values that go with them (a pass's override ending), in one block,
// without a duck, acknowledged like a retire.
//
// Device I/O (m5c-engine-io; spec, Protocol v0 item 46, "Channels and I/O"): the
// graph renders kRenderChannels (the stereo master) whatever the device opened;
// the driver writes them to the main output pair `first, first + 1` and silence to
// every other output channel. setMainOutput() takes effect through an atomic: the
// old pair fades out over fadeFrames device frames, then the new one fades in. A
// pair the device lacks plays on the first two. A test tone (startTestTone) is added
// to the device output after all of that, at the device rate (after device-side
// SRC), so it never reaches the graph, a meter of it, the capture bank or a
// recorder. The device inputs are metered per channel, while
// setDeviceInputMetering() is on, before anything else of the callback sees them.
// All of it is atomics and preallocated arrays: no queue, allocation or lock.

#include <algorithm>
#include <array>
#include <atomic>
#include <cstddef>
#include <chrono>
#include <cstdint>
#include <functional>
#include <limits>
#include <map>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <utility>
#include <vector>

#include "siann/dsp/loudness.hpp"
#include "siann/graph/graph.hpp"
#include "siann/host/interfaces.hpp"
#include "siann/realtime/capture_bank.hpp"
#include "siann/realtime/capture_loop.hpp"
#include "siann/realtime/click.hpp"
#include "siann/realtime/midi_capture.hpp"
#include "siann/realtime/midi_inbox.hpp"
#include "siann/rt/callback_timer.hpp"
#include "siann/rt/latest_mailbox.hpp"
#include "siann/rt/load_window.hpp"
#include "siann/rt/spsc_queue.hpp"

namespace siann::realtime {
class Recorder;
}

namespace siann::realtime {

// The test tone of Protocol v0 item 46 (m5c-engine-io): a sine at kTestToneHz,
// kTestToneDbfs peak on both channels of its pair (or on its one channel),
// kTestToneMs long at the device rate with a linear fade of kTestToneFadeMs at each end.
inline constexpr double kTestToneHz = 440.0;
inline constexpr double kTestToneDbfs = -20.0;
inline constexpr int kTestToneMs = 1'000;
inline constexpr int kTestToneFadeMs = 10;

// One device input channel's meter (m5c-engine-io): the peak the loudest since the
// previous take, the RMS of the newest block, and the blocks metered since start.
struct DeviceInputMeter {
    float peak = 0.0f;
    float rms = 0.0f;
    std::uint64_t blocks = 0;
};

namespace detail {
// A device input channel's meter, audio side (at namespace scope for GCC, as Handoff).
struct DeviceMeterSlot {
    std::atomic<float> peak{0.0f};
    std::atomic<float> held{0.0f};  // the loudest since the last take
    std::atomic<float> rms{0.0f};
};
// The audio thread stores to the slots: an atomic<float> that took a lock would
// break the realtime rules.
static_assert(std::atomic<float>::is_always_lock_free, "a device meter slot must be lock-free");
}  // namespace detail

}  // namespace siann::realtime

namespace siann::realtime {

enum class DriverState { stopped, realtime, offline, stopping };

namespace detail {
// A graph passed between the control side and the audio thread. Defined at
// namespace scope: GCC cannot evaluate the default member initializers of a
// class nested in a still-incomplete class for the queue's noexcept checks.
struct Handoff {
    graph::PreparedGraph* graph = nullptr;
    std::uint64_t epoch = 0;
    // The epoch whose slots this graph keeps: its own, or for a latency
    // recompile the family of the graph it was recompiled from.
    std::uint64_t family = 0;
};

// The readings of every MeterNode for one block, in schedule order. `entries`
// is sized once on the control side; the audio thread fills its first `count`.
struct MeterFrame {
    struct Entry {
        graph::NodeId slot = 0;
        graph::MeterReading reading{};
    };
    std::uint64_t epoch = 0;
    std::int64_t blockStart = 0;
    int frames = 0;
    std::size_t count = 0;
    std::vector<Entry> entries;
};
}  // namespace detail

// A count-in before a start (m5b-engine-punch-count-in): `beats` clicks spaced by
// `beatFrames` session frames (a fraction); none when beats is 0.
struct CountIn {
    std::int32_t beats = 0;
    double beatFrames = 0.0;
};

// A transport command for the audio thread (revision 3.1, "Locate"). The
// dispatcher sends a locate only after the butler is ready for its generation
// (or its timeout passed). `play` starts the transport at the same block
// boundary: play from stop is a locate to the current position with `play`.
// With a count-in the start waits for it (see "Count-in" above).
struct TransportCommand {
    std::uint64_t generation = 0;
    std::int64_t position = 0;
    bool play = false;
    CountIn countIn{};
};

namespace detail {
// The count-in in progress, audio side (at namespace scope for GCC, as Handoff).
struct CountInRun {
    bool active = false;
    std::uint64_t generation = 0;
    std::int32_t beats = 0;
    double beatFrames = 0.0;
    std::int64_t elapsed = 0;  // frames rendered since it started
    std::int64_t end = 0;      // the frame the transport starts at
    std::int32_t nextBeat = 0;
    std::int64_t nextBeatFrame = 0;
};
}  // namespace detail

// The master loudness (m5b-engine-load-loudness, Protocol v0 item 31), in LUFS;
// minus infinity for silence.
struct LoudnessReading {
    float momentary = -std::numeric_limits<float>::infinity();
    float shortTerm = -std::numeric_limits<float>::infinity();
    float integrated = -std::numeric_limits<float>::infinity();
};

// A cycle wrap armed for the audio thread (m5-ui-engine-loop-click). Disabled,
// nothing wraps. `generation` is the locate generation the butler prepared
// `left` under; a wrap applies it like a locate.
struct CycleCommand {
    bool enabled = false;
    std::int64_t left = 0;
    std::int64_t right = 0;
    std::uint64_t generation = 0;
};

// A node of the graph with `epoch` reported a new latency (pluginEventRt for
// built-in nodes). The driver answers with a recompile.
struct LatencyChange {
    std::uint64_t epoch = 0;
    graph::NodeId slot = 0;
    std::int64_t latency = 0;
};

// A latency change the driver could not compensate (spec, "Latency model":
// paths above the compensation limit are flagged, not silently misaligned).
// The recompile for `latency` on `slot` of the graph with `epoch` failed with
// a GraphError; that graph keeps playing with its old, now wrong compensation.
struct LatencyFault {
    std::uint64_t epoch = 0;
    graph::NodeId slot = 0;
    std::int64_t latency = 0;
    std::string code;  // GraphError::code(), e.g. compensation_limit
    std::string message;
};

// ---- write passes (m6a-write-passes) ----------------------------------------

// What a PassCommand does to the audio thread's table of open entries.
enum class PassAction : std::uint8_t { open, rebind, close };

// passInbox (spec, "Queues"): `slot` is a node of the graph with `epoch`, as
// for a ParamChange; a command for a newer epoch waits until that graph is live.
// open adds the entry `passId` for `paramId` of `slot`; rebind moves it to
// another graph's slot without ending its pass; close ends its pass and frees it.
// `afterParams` is the driver's: the parameter changes pushed before the command
// are applied before it, the later ones after (a close's final value is the last
// one sent before it, not a later gesture's).
struct PassCommand {
    std::uint32_t passId = 0;
    std::uint64_t epoch = 0;
    graph::NodeId slot = 0;
    std::uint32_t paramId = 0;
    PassAction action = PassAction::open;
    std::uint64_t afterParams = 0;
};

// Why a pass ended.
enum class PassEnd : std::uint8_t { closed, stopped, located, wrapped };

// automationOutbox (spec, "Queues"): a captured value, or a pass's end marker.
// `pass` numbers the entry's passes from 1 (a stop, locate or wrap starts the
// next); a close of an entry with no pass open pushes one end marker with pass
// 0, so the control side knows the entry is gone. On a value `sample` is the
// timeline position of the captured value and `dropped` counts the entry's values
// replaced in the pending slot since its previous record; on an end marker
// `sample` is the pass's last frame and `dropped` the pass's total.
struct AutomationRecord {
    std::uint32_t passId = 0;
    std::uint32_t pass = 0;
    bool end = false;
    PassEnd reason = PassEnd::closed;
    std::int64_t sample = 0;
    double value = 0.0;
    std::uint64_t dropped = 0;
};

// laneInbox (spec, "Queues"; Write modes, item 9): new lane curves for nodes of
// the graph with `epoch`. The audio thread swaps each node's curves with the
// entry's, then sets the parameters (no ramp), both before it renders the block:
// so a pass's lane and the end of its override are heard together. It hands the
// table back holding the old curves; `applied` says whether that graph (or its
// family) was live. `afterParams` and `afterPasses` are the driver's: the
// parameter changes and pass commands pushed before the table are applied before
// it, the later ones after.
struct LaneTable {
    struct Param {
        graph::NodeId slot = 0;
        std::uint32_t paramId = 0;
        double value = 0.0;
    };
    std::uint64_t epoch = 0;
    std::vector<std::pair<graph::NodeId, graph::FaderLanes>> entries;
    std::vector<Param> params{};
    std::uint64_t afterParams = 0;
    std::uint64_t afterPasses = 0;
    bool applied = false;
};

namespace detail {
// An entry of the audio thread's pass table (at namespace scope for GCC, as Handoff).
struct OpenPass {
    bool used = false;
    std::uint32_t passId = 0;
    std::uint64_t epoch = 0;
    graph::NodeId slot = 0;
    std::uint32_t paramId = 0;
    bool open = false;      // a pass is running
    std::uint32_t pass = 0;  // the running (or last) pass's number
    bool captured = false;  // the running pass has captured a value
    double last = 0.0;      // the last value captured (or seen)
    std::int64_t lastFrame = 0;
    bool pending = false;  // a value that found no room
    std::int64_t pendingSample = 0;
    double pendingValue = 0.0;
    std::uint64_t droppedSince = 0;  // values replaced since the last record
    std::uint64_t dropped = 0;       // and in the whole pass
    // An end that found the outbox full: sent before anything else of the entry.
    bool owesValue = false;
    bool owesEnd = false;
    bool closing = false;  // freed once nothing is owed
    AutomationRecord owedValue{};
    AutomationRecord owedEnd{};
};
}  // namespace detail

// What the engine tells users and agents about device-side SRC.
struct ResamplingState {
    bool active = false;
    std::int64_t deviceRate = 0;
    std::int64_t sessionRate = 0;
    std::int64_t addedLatencyFrames = 0;  // session frames, output plus input SRC
};

// The latency model's inputs for the running (or last started) device, all in
// session frames (spec, "Latency model"). Device latencies are converted from
// the device rate, rounding to nearest.
struct LatencyReport {
    std::int64_t sessionRate = 0;
    std::int64_t deviceRate = 0;
    std::int64_t inputLatencyFrames = 0;
    std::int64_t outputLatencyFrames = 0;
    std::int64_t srcOutputLatencyFrames = 0;  // output resampler lookahead plus the primed FIFO block
    std::int64_t srcInputLatencyFrames = 0;   // input resampler lookahead
    // The live graph's total latency (its output node's, the master path the
    // performer hears), read when the report is taken: it follows latent inserts
    // and their latency changes.
    std::int64_t monitoredPathLatencyFrames = 0;
    // A captured block stamped t lands at t - recordOffsetFrames.
    std::int64_t recordOffsetFrames = 0;
    // m6b-midi-record: a MIDI event stamped t lands at t - midiRecordOffsetFrames:
    // what the performer hears is the monitored path and the device output (with the
    // output resampler's terms) late, and an event waits one device callback (plus
    // the MIDI input's lead through SRC) before the span it lands in renders.
    std::int64_t midiRecordOffsetFrames = 0;
    // m5b-engine-monitoring. The FIFO carrying the resampled input to the
    // graph's blocks through SRC (0 on the direct path or without an input).
    std::int64_t srcMonitorFifoFrames = 0;
    // The live graph's slowest monitoring path (PreparedGraph::monitorPathLatency).
    std::int64_t monitorInputPathFrames = 0;
    // What a monitored input takes from the device input to the device output:
    // the device terms, the SRC terms with the FIFO, and monitorInputPathFrames.
    std::int64_t monitorRoundTripFrames = 0;
};

// One parameter change for the audio thread (revision 3.1, "Two channels into
// the audio thread"). `slot` is a node of the graph with `epoch`.
struct ParamChange {
    std::uint64_t epoch = 0;
    graph::NodeId slot = 0;
    std::uint32_t paramId = 0;
    double value = 0.0;
    int rampFrames = 0;
};

// One meter reading for the dispatcher (spec, "Queues": meterOutbox). `slot`
// is a MeterNode of the graph with `epoch`; the reading covers the `frames`
// frames from timeline position `blockStart`, measured inside the graph, so
// before the driver's duck and rise fades.
struct MeterSample {
    std::uint64_t epoch = 0;
    graph::NodeId slot = 0;
    std::int64_t blockStart = 0;
    int frames = 0;
    graph::MeterReading reading{};
};

class GraphDriver {
public:
    static constexpr std::size_t kDefaultMeterCapacity = 1024;
    // m6a-write-passes: automationOutbox, passInbox and the pass table.
    static constexpr std::size_t kDefaultAutomationCapacity = 4096;
    static constexpr std::size_t kPassInboxCapacity = 256;
    static constexpr std::size_t kMaxOpenPasses = 64;

    struct Options {
        int fadeFrames = 240;  // 5 ms at 48 kHz
        std::chrono::milliseconds ackTimeout{500};
        // MeterNodes metered per block; readings of further ones are dropped
        // and counted.
        std::size_t meterCapacity = kDefaultMeterCapacity;
        // Called on the control side (inside publish, poll or stop, never on
        // the audio thread) after a graph was retired and destroyed: swapped
        // out and acknowledged, superseded before it was sent, or released by
        // stop. The owner frees what only that graph used, such as streams.
        // A latency recompile shares the node instances of the graph it came
        // from, so the callback fires once per family: with the epoch
        // publish() returned, when the last graph of that family is retired.
        std::function<void(std::uint64_t epoch)> onRetired;
        // The clock each device callback is timed with, in nanoseconds; nullptr
        // is the steady clock. Tests pass one they advance themselves.
        std::int64_t (*nowNanos)() noexcept = nullptr;
        // The capture bank (m5b-engine-record): slots > 0 builds one here, owned
        // for the driver's life and fed every input block from the first start.
        CaptureOptions capture{};
        // automationOutbox's capacity in records (rounded up to a power of two);
        // tests pass a small one.
        std::size_t automationCapacity = kDefaultAutomationCapacity;
        // The MIDI capture bank (m6b-midi-record): slots > 0 builds one here, owned
        // for the driver's life and fed the MIDI input of every rendered span.
        MidiCaptureOptions midiCapture{};
    };

    explicit GraphDriver(Options options);
    ~GraphDriver();
    GraphDriver(const GraphDriver&) = delete;
    GraphDriver& operator=(const GraphDriver&) = delete;

    // Control side. Takes ownership; returns the graph's epoch.
    std::uint64_t publish(std::unique_ptr<graph::PreparedGraph> graph);

    // Opens and starts the device. The live graph (if any) is handed over
    // before the device starts; device blocks larger than the graph's maximum
    // block size are processed in chunks.
    void start(host::AudioDevice& device, const host::AudioDeviceConfig& config);

    // Stops the device (blocking until its callback has exited), installs a
    // pending graph if one was still in the inbox, retires everything else.
    void stop();

    // Handles swap acknowledgements, device loss and the watchdog.
    void poll();

    // The offline state (m6c-bounce; spec, "Graph ownership", Bounce). One
    // thread at a time drives the live graph: beginOffline() on the control
    // side stops the device (from realtime) and returns the live graph, or
    // nullptr without one (the state is unchanged then); throws
    // std::logic_error while already offline. Until endOffline() the caller
    // (the bounce worker, handed over with a happens-before) is the graph's only
    // thread: locateOffline() locates it, renderOfflineBlock() processes one
    // block of at most the graph's largest block with the transport rolling, no
    // rise, no click, no test tone and no SRC, and returns the output. A graph
    // published meanwhile waits, parameter changes, lanes and transport commands
    // wait in their inboxes, start() throws. endOffline() (control side again)
    // returns to stopped: installs the newest graph that waited and applies
    // what waited, as poll() does while stopped; a second call changes nothing.
    graph::PreparedGraph* beginOffline();
    void locateOffline(std::uint64_t generation, std::int64_t position) noexcept;
    const host::AudioBufferView& renderOfflineBlock(std::int64_t start, int frames) noexcept;
    void endOffline();

    // The control dispatcher's thread only (the single paramInbox producer).
    // Returns false when the queue is full. While stopped, queued changes are
    // applied to the live graph on the next poll(); the consumer moves between
    // the audio thread and the control side only across a device start or stop.
    bool pushParam(const ParamChange& change) noexcept;

    // The control dispatcher's thread only. While playing, the audio thread
    // ducks the output, moves the playhead, tells the graph (so streaming
    // nodes switch to the prepared data) and fades back in. While stopped,
    // the next poll() applies it. A command with `play` starts the transport
    // unless pause() named its generation or a later one.
    //
    // The last applied locate is replayed on every graph that becomes live
    // afterwards, so a graph compiled before a locate but swapped in after it
    // still follows that locate (nodes ignore a generation they already follow).
    bool pushLocate(const TransportCommand& command) noexcept;

    // The control dispatcher's thread only (the single producer, as for
    // pushLocate). The newest command wins; while stopped the next poll()
    // takes it. Returns false when the queue is full.
    bool pushCycle(const CycleCommand& command) noexcept;
    // m6a-write-passes. The control dispatcher's thread only (the single
    // passInbox producer). Returns false when the queue is full. While stopped
    // the next poll() applies it.
    bool pushPass(const PassCommand& command) noexcept;
    // The control thread only (the single automationOutbox consumer). While
    // stopped it also sends what an entry still owes, so a drain to false takes
    // every final value and end marker.
    bool popAutomation(AutomationRecord& record) noexcept;
    // Control side, on the dispatcher's thread: hands the live graph new lane
    // curves, and parameter values set in the same block, without a duck. One
    // swap at a time: false (and nothing sent) while one is unacknowledged.
    // While stopped it is applied at once. laneSwapsDone() counts the
    // acknowledged ones (poll() takes the acknowledgement and frees the old
    // curves); lastLaneSwapApplied() says whether the last one found its graph.
    bool swapLanes(std::unique_ptr<LaneTable> table);
    bool laneSwapInFlight() const noexcept { return laneInFlight_ != nullptr; }
    std::uint64_t laneSwapsSent() const noexcept { return laneSent_; }
    std::uint64_t laneSwapsDone() const noexcept { return laneDone_; }
    bool lastLaneSwapApplied() const noexcept { return laneApplied_; }

    // Wraps applied by the audio thread since construction.
    std::uint64_t cycleWraps() const noexcept { return cycleWraps_.load(std::memory_order_relaxed); }

    // Any non-realtime thread: the metronome on or off and its linear gain.
    void setClick(bool enabled, float gain) noexcept {
        clickGain_.store(gain, std::memory_order_relaxed);
        clickEnabled_.store(enabled, std::memory_order_release);
    }
    // Control side: the tempo table the click follows (session rate). Handed to
    // the audio thread like a graph; the one it replaces is destroyed here
    // after the audio thread retired it. Never fails (spec, "Queues",
    // clickInbox): at most kClickTempoTables tables are lent to the audio
    // thread at a time, so neither clickInbox nor clickRetire can be full when
    // pushed; past that the newest table waits here, replacing any older one
    // still waiting, and poll() hands it over once the audio thread has
    // retired enough.
    void setClickTempo(std::unique_ptr<const ClickTempo> tempo);
    // Tempo tables lent to the audio thread at most (the capacity of
    // clickInbox and of clickRetire).
    static constexpr std::size_t kClickTempoTables = 8;
    // Control side: the tempo tables owned here (lent, live or waiting).
    std::size_t clickTempoTables() const noexcept { return clickTempos_.size() + (pendingClickTempo_ ? 1 : 0); }

    // The control dispatcher's thread only (the single meterOutbox consumer).
    // meterOutbox is latest-value-wins (spec, "Queues"): every processed block
    // publishes one frame with a sample per MeterNode of the live graph and
    // replaces the frame the dispatcher has not read yet, so a read after any
    // stall returns the newest block, never a stale one. popMeter() returns
    // the samples of the newest frame not read yet, one per call, and false
    // when there is none.
    bool popMeter(MeterSample& sample) noexcept;
    // Samples that never reached the dispatcher: those of superseded frames
    // and of MeterNodes past meterCapacity().
    std::uint64_t meterDrops() const noexcept { return meterDrops_.load(std::memory_order_relaxed); }
    std::size_t meterCapacity() const noexcept { return options_.meterCapacity; }

    // Immediate transport, applied at the next block. Transport (transport.hpp)
    // is the production path: it starts through pushLocate() and pauses here,
    // passing the newest generation it has sent so that a start still queued
    // in transportInbox cannot restart the transport.
    void play() noexcept { playing_.store(true); }
    void pause(std::uint64_t throughGeneration = 0) noexcept {
        if (throughGeneration > pausedThrough_.load()) {
            pausedThrough_.store(throughGeneration);
        }
        playing_.store(false);
    }
    bool playing() const noexcept { return playing_.load(); }
    // m6c-bounce, control side, while realtime: the next callback fades the output
    // to silence over the fade length (the transport still rolling), then stops
    // the transport where the fade ended and keeps the output silent until the
    // device stops; fadedOut() turns true at the end of that callback. start()
    // clears both (spec, "Graph ownership", Bounce, item 1: a running transport
    // is ducked and stopped).
    void requestFadeOut() noexcept { fadeOutRequest_.store(true, std::memory_order_release); }
    bool fadedOut() const noexcept { return fadedOut_.load(std::memory_order_acquire); }
    // Any thread: a count-in holds the transport for a start that no pause covers.
    bool countingIn() const noexcept {
        return countingIn_.load(std::memory_order_acquire) &&
               countInGeneration_.load(std::memory_order_acquire) > pausedThrough_.load();
    }
    std::int64_t playhead() const noexcept { return playhead_.load(std::memory_order_acquire); }
    // The generation of the last locate the audio thread (or poll() while
    // stopped) applied (0: none). Read it before playhead(): the playhead then
    // belongs to that locate or a newer one.
    std::uint64_t appliedLocate() const noexcept { return appliedLocate_.load(std::memory_order_acquire); }

    // Control side. poll() drains the live graph's realtime outbox and
    // recompiles once per poll that saw a change. Changes from a graph that is
    // already being replaced are dropped: a recompiled successor compares
    // its nodes' latencies itself and reports again, and any other graph was
    // compiled from the nodes' latencies of its own.
    std::uint64_t latencyRecompiles() const noexcept { return latencyRecompiles_; }
    // Recompiles that failed (GraphError, e.g. compensation_limit); the live
    // graph then keeps playing with its old compensation, and latencyFault()
    // says so until a later recompile or publish succeeds.
    std::uint64_t latencyRecompileFailures() const noexcept { return latencyRecompileFailures_; }
    // Set while the live graph is misaligned because its latest recompile
    // failed; cleared by the next successful recompile or publish.
    const std::optional<LatencyFault>& latencyFault() const noexcept { return latencyFault_; }
    const std::optional<LatencyChange>& lastLatencyChange() const noexcept { return lastLatencyChange_; }

    // Control side: the live graph (nullptr when none), for inspection only.
    const graph::PreparedGraph* liveGraph() const noexcept;

    // While stopped: the recorder receives every input block (its own
    // arming decides what is kept). Pass nullptr to detach.
    void attachRecorder(Recorder* recorder);

    // The capture bank (nullptr without Options::capture.slots). Its slots are
    // armed and recorded while the device runs (m5b-engine-record); every
    // callback meters the armed ones and feeds their recorders, after the
    // transport's commands for that block are applied, stamped with the
    // playhead the block renders from (through SRC, as attachRecorder's).
    CaptureBank* captureBank() noexcept { return bank_.get(); }

    // The MIDI capture bank (nullptr without Options::midiCapture.slots). Every
    // rendered span hands it its MIDI input stamped with captureStamp(position), the
    // stamp of the capture bank's blocks (m6b-midi-record).
    MidiCaptureBank* midiCaptureBank() noexcept { return midiBank_.get(); }

    // Any non-realtime thread: while set, a block that reaches the right locator
    // renders straight through it (spec, "Cycle": the wrap is suspended while a
    // recording captures, so a take stays one contiguous run of the input). A
    // capture loop (setCaptureLoop) wraps all the same.
    void setCaptureActive(bool active) noexcept { captureActive_.store(active, std::memory_order_release); }
    bool captureActive() const noexcept { return captureActive_.load(std::memory_order_acquire); }

    // Control side, one thread: the range of the loop recording about to start, or
    // none once it has ended (m6b-loop-takes; spec, "Recording", Loop recording).
    // From the next callback on, a block that reaches its right locator wraps to its
    // left one, whatever the armed cycle says and although capture is active, and
    // the recorders and the bank are fed stamps that run on over the wraps. The
    // wrap applies the cycle command's generation when that prepared the same left
    // locator; without one the streams count underruns, as after a late locate.
    void setCaptureLoop(std::optional<CaptureLoop> loop) noexcept;
    // Any thread: the wraps of the loop since the bank's first recorder ran in it (0
    // without one): the recorders start after the loop is set, and a wrap before
    // them is no pass.
    std::int64_t capturePass() const noexcept;

    // What the device reported when it was opened by start().
    const host::AudioDeviceStatus& deviceStatus() const noexcept { return deviceStatus_; }

    // ---- device I/O (m5c-engine-io) ----
    // The channels the graph renders: the master's two.
    static constexpr int kRenderChannels = 2;
    static constexpr int kMaxDeviceInputMeters = 64;
    // Whether `channels` outputs from `first` are among the `outputs` opened. Never
    // adds to `first`, so a first near the top of int is a pair the device lacks.
    static constexpr bool pairFits(int first, int channels, int outputs) noexcept {
        return first >= 0 && channels >= 0 && channels <= outputs && first <= outputs - channels;
    }
    // The last first channel a main pair or a test tone can name: what a tone
    // request carries (eight bits), far above any device the host opens. The
    // protocol server and the engine host refuse a first above it (their
    // kMaxOutputFirst), so no count from a client reaches the audio thread unbounded.
    static constexpr int kMaxOutputFirst = 0xFF;
    // Any thread: the main output pair's first device channel; one outside 0 to
    // kMaxOutputFirst is stored as 0. A pair the opened device lacks plays on the
    // first two. Kept across start().
    void setMainOutput(int first) noexcept {
        mainFirst_.store(first < 0 || first > kMaxOutputFirst ? 0 : first, std::memory_order_release);
    }
    int mainOutput() const noexcept { return mainFirst_.load(std::memory_order_acquire); }
    // Control side, while the device runs: starts the test tone on `channels` (1 or
    // 2) outputs from `first`, or restarts it there (the one sounding fades out
    // first). False, and nothing sounds, when the device is not running or did not
    // open those channels, or for another channel count.
    bool startTestTone(int first, int channels = kRenderChannels) noexcept;
    // Any thread: the tone fades out (within kTestToneFadeMs) and ends.
    void stopTestTone() noexcept;
    // Any thread: a tone was asked for and has not ended.
    bool testToneSounding() const noexcept;
    // The tone's length in device frames, as start() set it.
    std::int64_t testToneFrames() const noexcept { return toneFrames_; }
    // Control side: whether the audio thread meters every device input channel.
    // Switched on from off, every channel's meter starts from silence: nothing of an
    // earlier run of the meters is read again. start() does the same for a newly
    // opened device (or input), with the metering kept as it was.
    void setDeviceInputMetering(bool on) noexcept;
    bool deviceInputMetering() const noexcept { return deviceMetering_.load(std::memory_order_acquire); }
    // The input channels the running (or last) device opened, at most kMaxDeviceInputMeters.
    int deviceInputChannels() const noexcept {
        return std::min(deviceStatus_.inputChannels, kMaxDeviceInputMeters);
    }
    // Blocks metered since construction (it stays while metering is off).
    std::uint64_t deviceInputBlocks() const noexcept { return deviceInputBlocks_.load(std::memory_order_acquire); }
    // One reader (the meter publisher): the channel's meter, its peak the loudest
    // since the previous take of it.
    DeviceInputMeter takeDeviceInputMeter(int channel) noexcept;

    // Set by start() and kept after stop() until the next start().
    const ResamplingState& resampling() const noexcept { return resampling_; }
    // Control side: the device's terms as start() set them, with the live graph's
    // latency as the monitored path's, both summed into recordOffsetFrames.
    LatencyReport latency() const noexcept;

    // Device frames the SRC path could not fill (output as silence). This is SRC
    // underfill, reported as `srcUnderruns`; it is not an xrun (deadline miss).
    std::uint64_t srcUnderruns() const noexcept { return srcUnderruns_.load(std::memory_order_acquire); }
    // Session frames the monitoring FIFO could not give a step (fed as silence).
    std::uint64_t srcMonitorUnderruns() const noexcept { return srcMonitorUnderruns_.load(std::memory_order_acquire); }

    // Control side (m6b-midi-input; MidiInputBank): what MIDI input port `port` (0 to
    // MidiInputBank::kPorts - 1) hears from the next callback on; nullptr: nothing.
    // Replaced or taken away, an inbox leaves an all-notes-off on every channel behind,
    // and is released by a later poll(). Kept over a stop: what waited in it while no
    // callback ran is discarded by start(), its channels ended.
    void setMidiInput(int port, std::shared_ptr<MidiInbox> inbox) { midiInputs_.set(port, std::move(inbox)); }
    const MidiInbox* midiInput(int port) const { return midiInputs_.wanted(port); }

    // MIDI events left out of full blocks since start() (m6b-midi-graph;
    // PreparedGraph::takeDroppedMidi), reported as `midiEventsDropped`.
    std::uint64_t midiEventsDropped() const noexcept { return midiEventsDropped_.load(std::memory_order_acquire); }

    // Every device callback since start(), timed around process(): callbacks,
    // deadline misses (the spec's xruns, reported as `xruns`) and the longest
    // callback. Written on the audio thread with atomics only; read anywhere.
    // This is where a hosted plugin's wait will show once a graph node runs its
    // processBlock inside this callback (spec, "Realtime rules and enforcement",
    // ADR-0018; M4 plugin node).
    const rt::CallbackTimer& callbackTiming() const noexcept { return timing_; }
    // DSP load (m5b-engine-load-loudness): fed from the same two clock reads per
    // callback as callbackTiming(), restarted by start().
    const rt::LoadWindow& load() const noexcept { return load_; }

    // The loudness meter on the master output (m5b-engine-load-loudness; spec,
    // "Master path", "Click"): BS.1770-4 at the session rate on each rendered
    // span after the graph's output and the duck and rise, before the click.
    // While the transport is stopped the span is fed as digital silence. The
    // meter is built by start() and rebuilt only when the session rate changes,
    // so it keeps its history across a graph swap, a stop and a device change;
    // before the first start every value is minus infinity. Read anywhere.
    LoudnessReading loudness() const noexcept {
        return LoudnessReading{loudnessMomentary_.load(std::memory_order_relaxed),
                               loudnessShortTerm_.load(std::memory_order_relaxed),
                               loudnessIntegrated_.load(std::memory_order_relaxed)};
    }
    // Control side: restarts the integrated value. The audio thread applies it
    // at its next callback (an atomic generation, no queue); while stopped it is
    // applied here.
    void requestLoudnessReset() noexcept;

    DriverState state() const noexcept { return state_; }
    std::uint64_t liveEpoch() const noexcept { return liveEpoch_; }
    bool transitionInFlight() const noexcept { return inFlight_.has_value(); }
    std::size_t ownedGraphs() const noexcept { return owned_.size(); }
    std::uint64_t watchdogTrips() const noexcept { return watchdogTrips_; }

private:
    using Handoff = detail::Handoff;
    struct SrcPath;

    void process(const host::AudioBufferView& input, const host::AudioBufferView& output) noexcept;
    std::int64_t nowNanos() const noexcept;  // audio thread: options_.nowNanos or the steady clock
    // `playing` turns true where a count-in ends inside the block.
    void renderBlock(const host::AudioBufferView& output, int offset, int frames, bool& playing) noexcept;
    void renderSpan(const host::AudioBufferView& output, int offset, int frames, bool playing) noexcept;
    void releaseNotes(std::int64_t position, int frames) noexcept;
    void wrapTo(std::int64_t left) noexcept;
    void adoptCaptureLoop() noexcept;  // audio thread, at the start of a callback
    void captureBankBlock(const host::AudioBufferView& input, std::int64_t stamp, bool playing) noexcept;
    void publishCapturePass() noexcept;
    // What the recorders are told a playhead is: run on over a loop's wraps.
    std::int64_t captureStamp(std::int64_t position) const noexcept {
        return looping_ ? position + loopPass_ * loop_.length() : position;
    }
    void addClick(const host::AudioBufferView& output, int offset, int frames, std::int64_t position) noexcept;
    void addCountIn(const host::AudioBufferView& output, int offset, int frames) noexcept;
    void startRolling(std::uint64_t generation) noexcept;
    void endCountIn(bool start) noexcept;
    void captureDirect(const host::AudioBufferView& input, int offset, int frames, std::int64_t stamp,
                       bool playing) noexcept;
    void drainCycle() noexcept;
    void drainClickTempo() noexcept;  // audio thread (or the control side while stopped)
    void reclaimClickTempos();        // control side
    void lendClickTempo();            // control side: hands pendingClickTempo_ over if it fits
    void processResampled(const host::AudioBufferView& input, const host::AudioBufferView& output,
                          bool playing) noexcept;
    // Device I/O (audio thread).
    host::AudioBufferView mainPair(const host::AudioBufferView& output) noexcept;
    void finishMainPair(const host::AudioBufferView& output) noexcept;
    void addTestTone(const host::AudioBufferView& output) noexcept;
    void meterDeviceInput(const host::AudioBufferView& input) noexcept;
    void clearDeviceInputMeters() noexcept;
    void srcStep(bool& playing) noexcept;
    void pushMonitor(const host::AudioBufferView& resampled) noexcept;
    host::AudioBufferView takeMonitorBlock() noexcept;
    void setUpResampling(const host::AudioDeviceConfig& config);
    // Applies the parameter changes up to the `upTo`th ever pushed.
    void drainParams(std::uint64_t upTo = std::numeric_limits<std::uint64_t>::max()) noexcept;
    // Write passes (audio thread, or the control side while stopped).
    void drainPasses(std::uint64_t upTo = std::numeric_limits<std::uint64_t>::max()) noexcept;
    // False when the table has no free entry yet (one is closing): retried.
    bool applyPass(const PassCommand& command) noexcept;
    void sendOwed(detail::OpenPass& entry) noexcept;
    void sendAllOwed() noexcept;
    void capturePasses(std::int64_t position, int frames) noexcept;
    void endPasses(PassEnd reason) noexcept;
    void endPass(detail::OpenPass& entry, PassEnd reason) noexcept;
    bool passBound(const detail::OpenPass& entry) const noexcept;
    std::size_t passReserve() const noexcept;
    bool pushAutomation(const AutomationRecord& record) noexcept;
    void drainLanes() noexcept;
    void applyLanes(LaneTable& table) noexcept;
    void reclaimLanes();
    void pushMeters(std::int64_t position, int frames) noexcept;
    void meterLoudness(const host::AudioBufferView& output, int offset, int frames, bool sounding) noexcept;
    void applyLoudnessReset() noexcept;  // audio thread, or the control side while stopped
    void publishLoudness() noexcept;
    void applyLocate(const TransportCommand& command) noexcept;
    void replayLocate() noexcept;
    void send(std::uint64_t epoch);
    void installDirectly(std::uint64_t epoch);
    void retire(std::uint64_t epoch);
    void drainRetired();
    void handleLatencyChanges();
    std::uint64_t publishInFamily(std::unique_ptr<graph::PreparedGraph> graph, std::uint64_t family);
    void finishStop();

    Options options_;
    DriverState state_ = DriverState::stopped;
    host::AudioDevice* device_ = nullptr;
    host::AudioDeviceStatus deviceStatus_{};
    Recorder* recorder_ = nullptr;
    std::unique_ptr<CaptureBank> bank_;
    std::unique_ptr<MidiCaptureBank> midiBank_;
    std::atomic<bool> captureActive_{false};
    // The loop recording's range: written by the control side under an odd
    // captureLoopTurn_, so the audio thread never adopts half of one.
    std::atomic<std::uint32_t> captureLoopTurn_{0};
    std::atomic<bool> captureLoopSet_{false};
    std::atomic<std::int64_t> captureLoopLeft_{0};
    std::atomic<std::int64_t> captureLoopRight_{0};
    std::atomic<std::uint64_t> capturePass_{0};  // the turn adopted, then 32 bits of loopPass_
    // Audio side.
    std::uint32_t loopTurn_ = 0;
    bool looping_ = false;
    CaptureLoop loop_{};
    std::int64_t loopPass_ = 0;
    bool loopBegun_ = false;  // a recorder has run in this loop, so its wraps count
    ResamplingState resampling_{};
    LatencyReport latency_{};
    std::unique_ptr<SrcPath> src_;  // built by start() when the rates differ
    std::atomic<std::uint64_t> srcUnderruns_{0};
    std::atomic<std::uint64_t> srcMonitorUnderruns_{0};
    std::atomic<std::uint64_t> midiEventsDropped_{0};
    MidiInputBank midiInputs_;
    // Audio side: a graph with MIDI rolled since its last block with rolling false, or
    // one with a MIDI input was processed, so notes may sound (m6b-midi-graph,
    // m6b-midi-input).
    bool notesMaySound_ = false;
    // Audio side: the input aligned with the buffer renderBlock() fills (no
    // channels without one), and the per-span view of it.
    static constexpr int kMaxRenderInputChannels = 64;
    host::AudioBufferView renderInput_{};
    std::array<float*, kMaxRenderInputChannels> renderInputPointers_{};
    std::array<float*, kMaxRenderInputChannels> captureInputPointers_{};  // a count-in's split input
    rt::CallbackTimer timing_;
    rt::LoadWindow load_;
    // The master loudness meter: built by start(), audio side while running.
    static constexpr int kLoudnessChannels = 2;
    std::unique_ptr<dsp::LoudnessMeter> loudnessMeter_;
    std::atomic<std::uint64_t> loudnessResetRequested_{0};
    std::uint64_t loudnessResetApplied_ = 0;
    // Written by the meter's thread, read anywhere; on their own cache line.
    alignas(rt::kCacheLine) std::atomic<float> loudnessMomentary_{-std::numeric_limits<float>::infinity()};
    std::atomic<float> loudnessShortTerm_{-std::numeric_limits<float>::infinity()};
    std::atomic<float> loudnessIntegrated_{-std::numeric_limits<float>::infinity()};

    // Control side: every graph this driver owns, by epoch.
    std::map<std::uint64_t, std::unique_ptr<graph::PreparedGraph>> owned_;
    std::uint64_t nextEpoch_ = 1;
    std::uint64_t liveEpoch_ = 0;
    std::optional<std::uint64_t> inFlight_;
    std::optional<std::uint64_t> waiting_;  // newest graph published during a transition
    std::chrono::steady_clock::time_point sentAt_{};
    std::uint64_t watchdogTrips_ = 0;
    std::atomic<bool> deviceLost_{false};
    std::map<std::uint64_t, std::uint64_t> families_;  // epoch -> family, for every owned graph
    std::uint64_t latencyRecompiles_ = 0;
    std::uint64_t latencyRecompileFailures_ = 0;
    std::optional<LatencyFault> latencyFault_;
    std::optional<LatencyChange> lastLatencyChange_;

    // Audio side.
    rt::SpscQueue<Handoff> graphInbox_{2};
    rt::SpscQueue<Handoff> retireOutbox_{2};
    rt::SpscQueue<ParamChange> paramInbox_{1024};
    ParamChange heldParam_{};
    bool paramHeld_ = false;  // heldParam_ waits for a newer graph to be swapped in
    std::uint64_t paramsPushed_ = 0;  // dispatcher side
    std::uint64_t paramsTaken_ = 0;   // audio side: popped, the held one included
    std::uint64_t passesPushed_ = 0;  // the same for passInbox
    std::uint64_t passesTaken_ = 0;
    graph::PreparedGraph* current_ = nullptr;
    std::uint64_t currentEpoch_ = 0;
    std::uint64_t currentFamily_ = 0;
    Handoff next_{};
    Handoff unsentRetire_{};
    bool retirePending_ = false;  // unsentRetire_ holds an acknowledgement to retry
    rt::SpscQueue<TransportCommand> transportInbox_{64};
    TransportCommand pendingLocate_{};
    bool locatePending_ = false;
    TransportCommand lastLocate_{};  // replayed on each graph that becomes live
    bool duckActive_ = false;  // ducking for a graph swap or a locate
    // The duck in progress ramps only the recompiled graph's affected edges.
    bool pathDuck_ = false;
    // After a recompile's swap: frames until the held edges are fully up
    // (the hold while rebuilt delay lines fill, then the rise), and which
    // edges (the live graph's holdEdges()).
    // Also a transport start of a graph that monitors: then pathEdges_ are its
    // startEdges() and startRise_ is set (nothing is held, nothing carries over
    // to a recompile's hold).
    int pathRise_ = 0;
    std::span<const std::uint8_t> pathEdges_;
    bool startRise_ = false;
    int duckRemaining_ = 0;
    bool fadeOut_ = false;  // requestFadeOut() taken: the output fades, then stays silent
    int fadeOutRemaining_ = 0;
    std::atomic<bool> fadeOutRequest_{false};
    std::atomic<bool> fadedOut_{false};
    int riseRemaining_ = 0;
    std::atomic<std::int64_t> playhead_{0};
    // Sequentially consistent: pause() and a starting locate must agree on
    // the final state (see applyLocate).
    std::atomic<bool> playing_{false};
    std::atomic<std::uint64_t> pausedThrough_{0};
    std::atomic<std::uint64_t> appliedLocate_{0};
    // Cycle (audio side once started).
    rt::SpscQueue<CycleCommand> cycleInbox_{64};
    CycleCommand cycle_{};
    std::atomic<std::uint64_t> cycleWraps_{0};
    // Click: settings from any thread, sound built by start(), tempo tables
    // owned here and lent to the audio thread.
    std::atomic<bool> clickEnabled_{false};
    std::atomic<float> clickGain_{1.0f};
    ClickSound clickSound_;
    std::vector<std::unique_ptr<const ClickTempo>> clickTempos_;  // control side: every table not yet retired
    std::unique_ptr<const ClickTempo> pendingClickTempo_;         // control side: the newest, not lent yet
    rt::SpscQueue<const ClickTempo*> clickInbox_{kClickTempoTables};
    rt::SpscQueue<const ClickTempo*> clickRetire_{kClickTempoTables};
    const ClickTempo* clickTempo_ = nullptr;  // audio side
    std::int64_t clickCursor_ = -1;           // the position the click expects next; -1: resync
    std::int64_t clickBeat_ = 0;
    std::int64_t clickBeatFrame_ = 0;
    std::size_t clickBurst_ = 0;  // samples of the burst played; at its size, none sounds
    bool clickAccent_ = false;
    // Count-in (audio side once started).
    detail::CountInRun countIn_{};
    std::size_t countInBurst_ = static_cast<std::size_t>(-1);  // samples played; at the burst's size, none
    bool countInAccent_ = false;
    std::atomic<bool> countingIn_{false};
    std::atomic<std::uint64_t> countInGeneration_{0};
    // Write passes: passInbox, the table, automationOutbox (audio side once
    // started), and the lane tables lent to the audio thread.
    rt::SpscQueue<PassCommand> passInbox_{kPassInboxCapacity};
    PassCommand heldPass_{};
    bool passHeld_ = false;  // heldPass_ waits for a newer graph to be swapped in
    std::array<detail::OpenPass, kMaxOpenPasses> passes_{};
    rt::SpscQueue<AutomationRecord> automationOutbox_;
    rt::SpscQueue<LaneTable*> laneInbox_{2};
    rt::SpscQueue<LaneTable*> laneRetire_{2};
    std::unique_ptr<LaneTable> laneInFlight_;  // control side
    std::uint64_t laneSent_ = 0;
    std::uint64_t laneDone_ = 0;
    bool laneApplied_ = false;
    rt::LatestMailbox<detail::MeterFrame> meterOutbox_;
    std::size_t meterCursor_ = 0;  // dispatcher side: next entry of meterOutbox_.front()
    std::atomic<std::uint64_t> meterDrops_{0};
    // Device I/O (m5c-engine-io). The main pair: wanted from any thread; the pair
    // rendered to and its level (0 to fadeFrames) on the audio side.
    std::atomic<int> mainFirst_{0};
    int appliedFirst_ = 0;
    int pairLevel_ = 0;
    std::array<float*, kRenderChannels> pairPointers_{};
    // The test tone: a request (generation << kToneShift | channels << 8 | first) and
    // the generation a stop covers, from the control side; what the audio thread
    // adopted and whether it sounds.
    static constexpr int kToneShift = 16;
    std::uint64_t toneNext_ = 0;  // control side
    std::atomic<std::uint64_t> toneRequest_{0};
    std::atomic<std::uint64_t> toneStop_{0};
    std::atomic<std::uint64_t> toneAdopted_{0};
    std::atomic<bool> toneActive_{false};
    // Set by start() for the device rate, read by the audio thread.
    std::int64_t toneFrames_ = 0;
    std::int64_t toneFade_ = 1;
    double toneStep_ = 0.0;
    double toneAmplitude_ = 0.0;
    // Audio side.
    std::uint64_t toneGeneration_ = 0;
    bool toneOn_ = false;
    int toneFirst_ = 0;
    int toneChannels_ = kRenderChannels;
    std::int64_t tonePosition_ = 0;
    std::int64_t toneEnd_ = 0;
    // The device input meters.
    std::atomic<bool> deviceMetering_{false};
    std::atomic<std::uint64_t> deviceInputBlocks_{0};
    std::array<detail::DeviceMeterSlot, kMaxDeviceInputMeters> deviceMeters_{};
};

}  // namespace siann::realtime

#pragma once

// A hosted plugin in the graph (architecture spec, "siann-graph and
// siann-engine" and "Realtime rules and enforcement"; m4-plugin-node).
//
// PluginNode wraps a PluginInstance it does not own: the instance table of
// siann-playback (or a render's own instance set) owns it and outlives every
// graph that holds the node. process() calls PluginInstance::process once per
// block, with SIANN's buffer views and the block's events: parameter values and,
// for the plugin of an instrument track's first slot, MIDI (below). A plugin's
// output events are counted by its host adapter and dropped. The node is processed by one driver at a time: the graph driver's
// callback, or the offline render thread for the render's own instances.
//
// Timing: a timed node (the realtime path) measures each process() call with
// `now` into an rt::CallbackTimer, atomics only: a deadline miss is a call
// longer than the block's period at sampleRate. The timer is the node's own or
// one passed in, so the counters can outlive the node (the instance table keeps
// them per instance across recompiles). An untimed node (offline) records
// nothing. Bypass: the input is copied to the output and the instance is not
// called; a bypassed node reports no latency.
//
// Parameters (m4-crash-recovery; spec, Protocol v0 item 20): setParameter(index,
// value) from the graph driver, on the thread that processes the node and between
// blocks, keeps the latest value per parameter index in a fixed set of
// PendingParameters; the next processed block hands them to the instance as
// BlockEventKind::parameterValue events at offset 0 (CLAP delivers them; JUCE's
// formats discard block events, so the engine host sets theirs on the main thread
// instead). A bypassed node keeps them for the first block it processes again. The
// set has room for one value per parameter the instance listed when the set was
// sized, so however many parameters are set while no block runs (the transport
// stopped), every one waits for the first block played; only an index past that
// list is dropped and counted (droppedParameters()), and the engine host never
// sends one (it sets such a parameter through PluginControl instead). The set is the
// node's own, sized from the instance's parameter list at construction, or one passed
// in, so values not yet delivered survive a recompile that builds a new node around
// the instance (the instance table keeps one per instance, like the timer).
//
// MIDI (m6b-midi-graph; spec, "MIDI", MIDI playback): setMidiSource() gives the node
// the MidiSourceNode before it, whose events go to the instance in the same block,
// after the parameter values of the same offset. The keys that sound are kept in a
// host::HeldNotes, the node's own or, as the timer, one passed in that outlives it.
// A node that has sounding keys and no source (its plugin was an instrument in an
// earlier graph and is none now) sends their note-offs at offset 0 of its next
// processed block.
//
// MIDI input (m6b-midi-input): setMidiInput() adds the track's MidiInputNode, whose
// events follow the source's at the same offset, and whose held keys are a
// MidiInputKeys handled like the clips'. The two lists together hold at most
// host::kMaxBlockOutputEvents events, every note-off before anything else; the rest
// are dropped and counted (takeDroppedMidi()).
//
// Sidechain (m6c-sidechain; spec, "Channels and I/O"): setKeyChannels() gives the
// node a second input port of that many channels, the key, which process() hands
// the instance through PluginInstance::processWithKey. The compiler aligns the key
// with the main input like any summing input. Bypassed, the node copies the main
// input only. Without a key the node has its one port, as before.
//
// Nothing here takes a lock or allocates after construction; a ctest check
// (SiannNoLocks.cmake) keeps lock names out of this file's source.

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <span>
#include <vector>

#include "siann/graph/automation.hpp"
#include "siann/graph/graph.hpp"
#include "siann/graph/midi_input_node.hpp"
#include "siann/graph/midi_source.hpp"
#include "siann/host/held_notes.hpp"
#include "siann/host/interfaces.hpp"
#include "siann/rt/callback_timer.hpp"

namespace siann::graph {

using NowNanos = std::int64_t (*)() noexcept;

// std::chrono::steady_clock in nanoseconds.
std::int64_t steadyNowNanos() noexcept;

// Parameter values waiting for an instance's next processed block, one slot per
// parameter index below capacity(). resize() allocates and runs before any node holds
// the set; set() and the block's events() / clear() run on the one thread that
// processes the instance's node and never allocate; dropped() and capacity() on any
// thread.
class PendingParameters {
public:
    PendingParameters() = default;
    explicit PendingParameters(std::size_t parameterCount) { resize(parameterCount); }

    // Room for indices 0 to parameterCount - 1; forgets what is pending.
    void resize(std::size_t parameterCount);
    std::size_t capacity() const noexcept { return capacity_.load(std::memory_order_relaxed); }
    // The latest value per index wins; an index at or past capacity() is dropped and counted.
    void set(std::uint32_t index, double value) noexcept;
    std::span<const host::BlockEvent> events() const noexcept { return {events_.data(), count_}; }
    void clear() noexcept;
    std::uint64_t dropped() const noexcept { return dropped_.load(std::memory_order_relaxed); }

private:
    static constexpr std::uint32_t kNotPending = 0xFFFF'FFFFu;
    std::vector<host::BlockEvent> events_;   // the pending ones first, in the order first set
    std::vector<std::uint32_t> positionOf_;  // by index: its place in events_, or kNotPending
    std::size_t count_ = 0;
    std::atomic<std::size_t> capacity_{0};
    std::atomic<std::uint64_t> dropped_{0};
};

// A reading lane on one of the instance's parameters (m6a-precision): the
// parameter's index in the instance's list and its curve (normalized domain).
struct ParameterLane {
    std::uint32_t index = 0;
    AutomationCurve curve;
};

// Point events a node hands its instance in one block beyond one per lane
// (architecture spec, "Precision contract", M6a amendments 2).
inline constexpr std::size_t kMaxLanePointEventsPerBlock = 1024;

class PluginNode final : public Node {
public:
    PluginNode(host::PluginInstance& instance, int channels, std::int64_t sampleRate, bool timed,
               NowNanos now = &steadyNowNanos, rt::CallbackTimer* sharedTimer = nullptr,
               PendingParameters* sharedParameters = nullptr, host::HeldNotes* sharedHeldNotes = nullptr,
               MidiInputKeys* sharedInputKeys = nullptr);

    std::vector<int> inputPorts() const override {
        return keyChannels_ > 0 ? std::vector<int>{channels_, keyChannels_} : std::vector<int>{channels_};
    }
    // Control thread, before the node is added to a builder: a key port of
    // `channels` (0: none).
    void setKeyChannels(int channels) noexcept { keyChannels_ = channels; }
    int keyChannels() const noexcept { return keyChannels_; }
    int outputChannels() const override { return channels_; }
    // The instance's latency (read every block by the graph), 0 while bypassed.
    std::int64_t latency() const override;
    void process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                 const AudioBufferView& output) noexcept override;
    // The driver, between blocks: `paramId` is the parameter's index in the
    // instance's parameter list, `value` normalized. rampFrames is not used: the
    // value lands at the start of the next processed block.
    void setParameter(std::uint32_t paramId, double value, int rampFrames) noexcept override;
    // Any thread: parameter indices dropped because they were past the pending set.
    std::uint64_t droppedParameters() const noexcept { return parameters_->dropped(); }
    // Any thread: how many parameter indices the pending set holds.
    std::size_t pendingParameterCapacity() const noexcept { return parameters_->capacity(); }

    // Control thread, before the node is processed: the slot's reading lanes
    // (m6a-precision; architecture spec, "Precision contract", M6a amendments 2).
    // A lane without points, or on an index past the parameters the pending set
    // holds, is dropped. Each processed block then hands the instance, besides
    // the pending values of parameters no lane reads, one event per lane at
    // offset 0 with the lane's value at the block's first compensated sample
    // (blockStart - arrivalLatency) and, when the instance's capabilities report
    // sampleAccurateParameters, one at the offset of every point inside the
    // block with the point's value, up to kMaxLanePointEventsPerBlock of them;
    // the events go sorted by offset, then parameter index. The room for them is
    // allocated here.
    void setLanes(std::vector<ParameterLane> lanes);

    // Control thread, before the node is processed: the source whose events the
    // instance gets, in the same graph and with an edge into this node (not owned).
    // It follows this node's keys from here on. Ignored, with false returned, for an
    // instance that takes no MIDI.
    bool setMidiSource(MidiSourceNode& source);
    // The same for the track's MIDI input, between the source and this node.
    bool setMidiInput(MidiInputNode& input);
    // The thread that processes the node: the events dropped since the last call.
    std::uint64_t takeDroppedMidi() noexcept;

    // Any thread; takes effect at the next block.
    void setBypass(bool bypass) noexcept { bypass_.store(bypass, std::memory_order_release); }
    bool bypassed() const noexcept { return bypass_.load(std::memory_order_acquire); }

    // Any thread: the counters of the timer this node records into.
    const rt::CallbackTimer& timer() const noexcept { return *timer_; }
    host::PluginInstance& instance() const noexcept { return *instance_; }

private:
    // The block's events with the lanes': `laneEvents_`, filled and sorted here.
    host::EventList laneBlockEvents(const ProcessContext& context) noexcept;
    bool laned(std::uint32_t index) const noexcept;
    // `parameters` and the block's MIDI, the clips' and then the input's, in one list
    // by offset.
    host::EventList withMidi(host::EventList parameters) noexcept;
    void reserveEvents();

    host::PluginInstance* instance_;  // not owned
    std::vector<ParameterLane> lanes_;
    std::vector<host::BlockEvent> laneEvents_;  // room for pending, one per lane and the point bound
    bool sampleAccurate_ = false;
    int channels_;
    int keyChannels_ = 0;
    std::int64_t sampleRate_;
    bool timed_;
    NowNanos now_;
    rt::CallbackTimer ownTimer_;
    rt::CallbackTimer* timer_;
    PendingParameters ownParameters_;
    PendingParameters* parameters_;
    host::HeldNotes ownHeldNotes_;
    host::HeldNotes* heldNotes_;
    bool takesMidi_;
    const MidiSourceNode* midiSource_ = nullptr;  // not owned: a node of the same graph
    MidiInputKeys ownInputKeys_;
    MidiInputKeys* inputKeys_;
    const MidiInputNode* midiInput_ = nullptr;  // not owned: a node of the same graph
    std::uint64_t droppedMidi_ = 0;
    // For an instance that takes MIDI: the merged list, then room for the note-offs
    // of a node without a source and of one without an input.
    std::vector<host::BlockEvent> events_;
    std::atomic<bool> bypass_{false};
};

}  // namespace siann::graph

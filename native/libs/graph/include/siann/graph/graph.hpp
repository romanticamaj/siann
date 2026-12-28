#pragma once

// The processing graph (architecture spec, "Realtime data flow" and "Latency
// model"). A GraphBuilder collects nodes and edges; compile() checks the graph,
// orders it, computes plugin delay compensation and preallocates every buffer.
// PreparedGraph::process() then runs without allocating, locking or throwing.
//
// Latency: a node's arrival latency is the maximum output latency over all of
// its incoming edges (across every input port, so sidechain inputs line up with
// the main input); its output latency adds its own reported latency. Every
// edge is delayed by arrival(destination) - output(source). Summation follows
// edge insertion order, so results are deterministic.
//
// A node whose reported latency changes after compile (a plugin's
// pluginEventRt for built-in nodes) is reported through a preallocated
// realtime outbox: process() compares each node's latency() with what it last
// reported and pushes one LatencyChange per change. The graph's compensation
// stays as compiled; the control side answers with recompile().
//
// recompile() is the latency model's "recompile with state migration": the
// new graph shares every node instance and every compensation delay line
// whose length is unchanged with the graph it came from, rebuilds only the
// delay lines whose compensation changed, and marks the affected edges (those
// with a rebuilt delay line or leaving a node whose latency changed). The
// graph driver ramps only those edges around the swap. Exactly one of the two
// graphs is processed per block, so shared instances are never processed
// twice; whichever graph is destroyed last frees them, on the control side.

#include <array>
#include <cstdint>
#include <memory>
#include <span>
#include <stdexcept>
#include <string>
#include <vector>

#include "siann/graph/automation.hpp"
#include "siann/host/buffer.hpp"

namespace siann::graph {

using host::AudioBufferView;

// The MIDI inputs of one block (m6b-midi-input; spec, "MIDI", MIDI input): each port's
// events at their offsets in it, in order.
struct MidiInputBlock {
    static constexpr int kPorts = 8;
    std::array<host::EventList, static_cast<std::size_t>(kPorts)> ports{};
};

struct ProcessContext {
    std::int64_t blockStart = 0;  // timeline position of the first frame, in samples
    int frames = 0;
    // m5b-engine-monitoring: false while the transport is stopped (a graph that
    // monitors runs then): players output silence and keep their position.
    bool rolling = true;
    // The block's device input at the session rate, at least `frames` long, or
    // nullptr without one. MonitorInputNode reads it.
    const AudioBufferView* input = nullptr;
    // m6b-midi-input: the block's MIDI input, or nullptr. MidiInputNode reads it.
    const MidiInputBlock* midiInput = nullptr;
    // m6a-lanes (spec, "Latency model"): the node's compiled arrival latency,
    // set per node by PreparedGraph::process. Frame i of the block carries the
    // audio of timeline position blockStart + i - arrivalLatency, where a node
    // evaluates its automation.
    std::int64_t arrivalLatency = 0;
    // m6c-bounce: the graph renders offline (GraphDriver::renderOfflineBlock). A
    // MonitorInputNode then outputs its clips from the first frame and never the
    // input, as an offline render that ignores `monitor`.
    bool offline = false;
};

class Node {
public:
    virtual ~Node() = default;

    // Channel count of each input port (empty for sources).
    virtual std::vector<int> inputPorts() const { return {}; }
    virtual int outputChannels() const = 0;
    virtual std::int64_t latency() const { return 0; }

    // Non-realtime: allocate whatever process() needs.
    virtual void prepare(int maxBlockFrames) { (void)maxBlockFrames; }

    // inputs[i] holds the aligned sum of everything connected to port i.
    virtual void process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                         const AudioBufferView& output) noexcept = 0;

    // Audio thread, between blocks: moves a parameter to value over rampFrames
    // (0 = immediately). Unknown parameter IDs are ignored.
    virtual void setParameter(std::uint32_t paramId, double value, int rampFrames) noexcept {
        (void)paramId;
        (void)value;
        (void)rampFrames;
    }

    // Audio thread, between blocks: the transport jumped to `position` for the
    // locate with `generation` (revision 3.1, "Locate").
    virtual void onLocate(std::uint64_t generation, std::int64_t position) noexcept {
        (void)generation;
        (void)position;
    }

    // m6a-write-passes. Audio thread: the value a parameter holds (what
    // setParameter last set, before any ramp), for a write pass to capture;
    // false for a parameter the node does not have.
    virtual bool parameterValue(std::uint32_t paramId, double& value) const noexcept {
        (void)paramId;
        (void)value;
        return false;
    }
    // Audio thread, between blocks: swaps the node's lane curves with `lanes`
    // (vectors change hands, nothing allocates or is freed), which then holds
    // the old ones for the control side to free. A node without lanes ignores it.
    virtual void swapLanes(FaderLanes& lanes) noexcept { (void)lanes; }
};

class GraphError : public std::runtime_error {
public:
    GraphError(std::string code, const std::string& message);

    // One of: unknown_node, invalid_port, channel_mismatch, cycle, no_output,
    // compensation_limit, invalid_block_size, not_a_monitor.
    const std::string& code() const noexcept { return code_; }

private:
    std::string code_;
};

using NodeId = std::size_t;

// Channels a meter reports; wider nodes report their first channels.
inline constexpr int kMaxMeterChannels = 2;

// Peak and RMS of one block, per channel. Fixed size, so it travels through
// the realtime queues without allocating. channels == 0 means no reading.
struct MeterReading {
    int channels = 0;
    std::array<float, kMaxMeterChannels> peak{};
    std::array<float, kMaxMeterChannels> rms{};
};

class PreparedGraph;

// A node of a compiled graph now reports `latency` (audio thread to control side).
struct LatencyChange {
    NodeId slot = 0;
    std::int64_t latency = 0;
};

// A duck-and-swap ramp on some edges of a graph (revision 3.1, "Publishing
// and retiring graphs"). At frame i of the block, with r = max(remaining - i, 0),
// a ramped edge's gain is min(r, fadeFrames) / fadeFrames while ducking and
// 1 - min(r, fadeFrames) / fadeFrames while rising, so a rise with remaining
// above fadeFrames first holds the edges at zero. `edges` is indexed like the
// graph's edges (rampedEdges() of a recompiled graph fits the graph it was
// recompiled from); an empty or mismatched mask ramps nothing.
struct EdgeRamp {
    std::span<const std::uint8_t> edges;
    int fadeFrames = 0;
    int remaining = 0;
    bool rising = false;
};

class GraphBuilder {
public:
    NodeId add(std::unique_ptr<Node> node, std::string name);
    // The node added as `id`, before compile (nullptr for an unknown id): what a
    // later wiring pass asks of it, such as its input ports (m6c-sidechain).
    const Node* node(NodeId id) const noexcept { return id < nodes_.size() ? nodes_[id].get() : nullptr; }
    // Sums the source's output, times gain, into the destination's input port.
    void connect(NodeId from, NodeId to, int port = 0, float gain = 1.0f);
    // The same, as the low-latency monitoring edge of a strip (spec, "Latency
    // model", m5b-engine-monitoring): `monitor` is the MonitorInputNode at the
    // head of the strip `from` ends. The edge's compensation delay line keeps
    // running, and its output crossfades from the delayed to the undelayed
    // signal by the node's input blend, frame for frame, so monitored input
    // skips the compensation and the strip's clips keep it. compile() throws
    // not_a_monitor when `monitor` is no MonitorInputNode.
    void connectLowLatency(NodeId from, NodeId to, NodeId monitor, int port = 0, float gain = 1.0f);
    void setOutput(NodeId node);

    // Default limit on any single edge's compensation delay, in samples.
    static constexpr std::int64_t kDefaultCompensationLimit = std::int64_t{1} << 20;

    std::unique_ptr<PreparedGraph> compile(int maxBlockFrames,
                                           std::int64_t compensationLimit = kDefaultCompensationLimit) &&;

private:
    struct EdgeSpec {
        NodeId from;
        NodeId to;
        int port;
        float gain;
        NodeId monitor;  // kNoMonitor for an ordinary edge
    };
    static constexpr NodeId kNoMonitor = static_cast<NodeId>(-1);
    std::vector<std::unique_ptr<Node>> nodes_;
    std::vector<std::string> names_;
    std::vector<EdgeSpec> edges_;
    NodeId output_ = static_cast<NodeId>(-1);
};

class PreparedGraph {
public:
    ~PreparedGraph();
    PreparedGraph(const PreparedGraph&) = delete;
    PreparedGraph& operator=(const PreparedGraph&) = delete;

    // Processes one block of at most maxBlockFrames frames.
    void process(const ProcessContext& context) noexcept;
    // The same, with the edges in `ramp` scaled by its gain.
    void process(const ProcessContext& context, const EdgeRamp& ramp) noexcept;

    // Control side: a new graph for the nodes' current latencies, migrating
    // state (see the header comment). Safe while this graph is live on the
    // audio thread: it reads only compiled data and each node's latency().
    // Throws GraphError("compensation_limit") like compile().
    std::unique_ptr<PreparedGraph> recompile() const;

    // The graph this one was recompiled from (nullptr after compile()).
    // Only for identity checks: that graph may have been destroyed.
    const PreparedGraph* recompiledFrom() const noexcept;
    // Per edge, 1 when a recompile changed it (empty after compile()).
    std::span<const std::uint8_t> rampedEdges() const noexcept;
    bool edgeRamped(NodeId from, NodeId to, int port = 0) const noexcept;
    // Frames after the swap until every rebuilt delay line has filled and its
    // signal reached the output: the affected edges stay at zero that long.
    std::int64_t settleFrames() const noexcept;
    // Audio thread, when this recompiled graph is swapped in: the edges to
    // hold and raise after the swap, rampedEdges() plus `carried` (edges a
    // previous recompile's hold or rise still covers: their delay lines,
    // shared with this graph, may still be filling). Written into a buffer
    // preallocated by recompile(); valid until the next call. A `carried`
    // that does not fit this graph's edges is ignored; empty after compile().
    std::span<const std::uint8_t> holdEdges(std::span<const std::uint8_t> carried) noexcept;
    // The node instance in a slot (nullptr for an unknown slot).
    const Node* nodeAt(NodeId slot) const noexcept;

    // The output node's buffer after process().
    const AudioBufferView& output() const noexcept;

    // A node's output buffer after process() (m6c-bounce: a stem's tap), at the
    // graph's largest block; the first frames of the last process() are this
    // block's. outputLatency(node) frames behind the timeline. An unknown slot
    // gives an empty view (channelCount 0), never another node's buffer.
    const AudioBufferView& nodeOutput(NodeId node) const noexcept;
    int outputChannels() const noexcept;
    int maxBlockFrames() const noexcept;

    // Output latency of the output node: how far its signal trails the timeline.
    std::int64_t totalLatency() const noexcept;

    // m5b-engine-monitoring: true when a node is a MonitorInputNode, or a
    // MidiInputNode (m6b-midi-input): the driver then runs the graph while the
    // transport is stopped.
    bool monitors() const noexcept;
    // m6b-midi-graph: true when a node is a MidiSourceNode (the driver then processes
    // the graph for one more block after a stop, which sends the note-offs).
    bool holdsMidi() const noexcept;
    // m6b-midi-input: true when a node is a MidiInputNode (the driver then processes
    // the graph after this one for at least a block, which ends the input's keys).
    bool hearsMidiInput() const noexcept;
    // After process(), on its thread: the MIDI events its sources, inputs and plugin
    // nodes dropped since the last call.
    std::uint64_t takeDroppedMidi() noexcept;
    // Per edge, 1 when it leaves a source (a node without input ports: a clip
    // player, a disk stream). A transport start of a graph that monitors raises
    // only these edges, since such a graph is audible while stopped: the
    // timeline fades in and the monitored input (which enters through a
    // MonitorInputNode, never a source) keeps its level.
    std::span<const std::uint8_t> startEdges() const noexcept;
    // The latency of the slowest low-latency monitoring path: the output latency
    // of its edge's source (the strip's own inserts) plus what the graph adds
    // after the edge's destination (the master path). 0 without one.
    std::int64_t monitorPathLatency() const noexcept;

    // Compensation delay applied on the edge from -> to at port; -1 if absent.
    std::int64_t edgeCompensation(NodeId from, NodeId to, int port = 0) const noexcept;
    std::int64_t outputLatency(NodeId node) const noexcept;

    // Audio thread, between blocks. Ignored for an unknown node.
    void setParameter(NodeId node, std::uint32_t paramId, double value, int rampFrames) noexcept;
    // m6a-write-passes. Audio thread: Node::parameterValue of a slot (false for
    // an unknown slot), Node::swapLanes of a slot (ignored for an unknown one),
    // and a node's compiled arrival latency (ProcessContext::arrivalLatency; 0
    // for an unknown slot).
    bool parameterValue(NodeId node, std::uint32_t paramId, double& value) const noexcept;
    void swapLanes(NodeId node, FaderLanes& lanes) noexcept;
    std::int64_t arrivalLatency(NodeId node) const noexcept;
    // Audio thread, between blocks: tells every node about a locate.
    void locate(std::uint64_t generation, std::int64_t position) noexcept;
    std::size_t nodeCount() const noexcept;

    // Every MeterNode, in schedule order.
    std::span<const NodeId> meteredNodes() const noexcept;
    // The reading of a MeterNode after process(); empty for any other node.
    MeterReading meterReading(NodeId node) const noexcept;
    // Control side: the next latency change reported by process(), oldest
    // first. Single consumer; the thread that calls process() is the producer.
    // Each change is reported once; while a node's change waits here, its
    // later changes coalesce and the newest follows once this one is taken.
    bool popLatencyChange(LatencyChange& change) noexcept;

private:
    friend class GraphBuilder;
    struct Impl;
    explicit PreparedGraph(std::unique_ptr<Impl> impl);
    std::unique_ptr<Impl> impl_;
};

}  // namespace siann::graph

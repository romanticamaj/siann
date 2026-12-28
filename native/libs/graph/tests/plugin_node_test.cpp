#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <memory>
#include <vector>

#include "plugin_double.hpp"
#include "siann/graph/graph.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/graph/plugin_node.hpp"
#include "siann/rt/realtime_thread.hpp"

// PluginNode (architecture spec, "siann-graph and siann-engine"; m4-plugin-node).

using namespace siann::graph;
using siann::test::DoublePlugin;
using siann::test::fakeNow;

namespace {

// A source of a constant, per channel: channel c is 0.25 * (c + 1).
class ConstantNode final : public Node {
public:
    explicit ConstantNode(int channels) : channels_(channels) {}
    int outputChannels() const override { return channels_; }
    void process(const ProcessContext&, std::span<const AudioBufferView>, const AudioBufferView& output) noexcept override {
        for (int c = 0; c < output.channelCount; ++c) {
            for (int i = 0; i < output.frames; ++i) {
                output.channel(c)[i] = 0.25f * static_cast<float>(c + 1);
            }
        }
    }

private:
    int channels_;
};

struct Rig {
    std::unique_ptr<PreparedGraph> graph;
    PluginNode* node = nullptr;
    NodeId slot = 0;
};

Rig build(DoublePlugin& plugin, bool timed = true, int channels = 2) {
    GraphBuilder b;
    const NodeId source = b.add(std::make_unique<ConstantNode>(channels), "source");
    auto node = std::make_unique<PluginNode>(plugin, channels, 48'000, timed, &fakeNow);
    PluginNode* raw = node.get();
    const NodeId slot = b.add(std::move(node), "plugin");
    b.connect(source, slot);
    b.setOutput(slot);
    return {std::move(b).compile(256), raw, slot};
}

}  // namespace

TEST_CASE("PluginNode calls process once per block with an empty event list", "[graph][plugin]") {
    DoublePlugin plugin(0, 2.0f);
    Rig rig = build(plugin);
    rig.graph->process(ProcessContext{0, 256});
    CHECK(plugin.calls.load() == 1);
    CHECK(plugin.lastEventCount.load() == 0);
    CHECK(rig.graph->output().channel(0)[10] == 0.5f);
    CHECK(rig.graph->output().channel(1)[10] == 1.0f);
    rig.graph->process(ProcessContext{256, 100});
    CHECK(plugin.calls.load() == 2);
    CHECK(rig.node->inputPorts() == std::vector<int>{2});
    CHECK(rig.node->outputChannels() == 2);
}

TEST_CASE("A bypassed PluginNode copies its input and never calls process", "[graph][plugin]") {
    DoublePlugin plugin(32, 2.0f);
    Rig rig = build(plugin);
    rig.node->setBypass(true);
    CHECK(rig.node->bypassed());
    CHECK(rig.node->latency() == 0);
    rig.graph->process(ProcessContext{0, 256});
    CHECK(plugin.calls.load() == 0);
    CHECK(rig.graph->output().channel(0)[0] == 0.25f);
    CHECK(rig.graph->output().channel(1)[0] == 0.5f);
    rig.node->setBypass(false);
    CHECK(rig.node->latency() == 32);
    rig.graph->process(ProcessContext{256, 256});
    CHECK(plugin.calls.load() == 1);
}

TEST_CASE("PluginNode reports the instance's latency and its changes", "[graph][plugin][latency]") {
    DoublePlugin plugin(64);
    Rig rig = build(plugin);
    CHECK(rig.node->latency() == 64);
    CHECK(rig.graph->totalLatency() == 64);
    LatencyChange change;
    rig.graph->process(ProcessContext{0, 256});
    CHECK_FALSE(rig.graph->popLatencyChange(change));
    plugin.setLatency(512);
    rig.graph->process(ProcessContext{256, 256});
    REQUIRE(rig.graph->popLatencyChange(change));
    CHECK(change.slot == rig.slot);
    CHECK(change.latency == 512);
    CHECK(rig.graph->recompile()->totalLatency() == 512);
}

TEST_CASE("Each PluginNode times its own process calls", "[graph][plugin][timing]") {
    DoublePlugin slow;
    DoublePlugin fast;
    GraphBuilder b;
    const NodeId source = b.add(std::make_unique<ConstantNode>(2), "source");
    auto slowNode = std::make_unique<PluginNode>(slow, 2, 48'000, true, &fakeNow);
    auto fastNode = std::make_unique<PluginNode>(fast, 2, 48'000, true, &fakeNow);
    PluginNode* slowRaw = slowNode.get();
    PluginNode* fastRaw = fastNode.get();
    const NodeId a = b.add(std::move(slowNode), "slow");
    const NodeId c = b.add(std::move(fastNode), "fast");
    const NodeId master = b.add(std::make_unique<BusNode>(2), "master");
    b.connect(source, a);
    b.connect(source, c);
    b.connect(a, master);
    b.connect(c, master);
    b.setOutput(master);
    auto graph = std::move(b).compile(256);

    // 256 frames at 48 kHz is 5.33 ms; the slow one takes 20 ms, the fast one 1 ms.
    slow.processNanos.store(20'000'000);
    fast.processNanos.store(1'000'000);
    for (int i = 0; i < 3; ++i) {
        graph->process(ProcessContext{i * 256, 256});
    }
    CHECK(slowRaw->timer().callbacks() == 3);
    CHECK(slowRaw->timer().misses() == 3);
    CHECK(slowRaw->timer().maxCallbackNanos() == 20'000'000);
    CHECK(fastRaw->timer().callbacks() == 3);
    CHECK(fastRaw->timer().misses() == 0);
    CHECK(fastRaw->timer().maxCallbackNanos() == 1'000'000);
}

TEST_CASE("An untimed PluginNode (offline) records nothing", "[graph][plugin][timing]") {
    DoublePlugin plugin;
    plugin.processNanos.store(20'000'000);
    Rig rig = build(plugin, false);
    rig.graph->process(ProcessContext{0, 256});
    CHECK(plugin.calls.load() == 1);
    CHECK(rig.node->timer().callbacks() == 0);
    CHECK(rig.node->timer().misses() == 0);
}

TEST_CASE("A PluginNode can time into a timer it does not own", "[graph][plugin][timing]") {
    DoublePlugin plugin;
    siann::rt::CallbackTimer shared;
    GraphBuilder b;
    const NodeId source = b.add(std::make_unique<ConstantNode>(2), "source");
    const NodeId slot = b.add(std::make_unique<PluginNode>(plugin, 2, 48'000, true, &fakeNow, &shared), "plugin");
    b.connect(source, slot);
    b.setOutput(slot);
    auto graph = std::move(b).compile(256);
    plugin.processNanos.store(6'000'000);
    graph->process(ProcessContext{0, 256});
    CHECK(shared.callbacks() == 1);
    CHECK(shared.misses() == 1);
}

TEST_CASE("PluginNode does not allocate while processing", "[graph][plugin][rt]") {
    DoublePlugin plugin(16);
    Rig rig = build(plugin);
    const auto before = siann::rt::allocationViolations();
    {
        siann::rt::ScopedRealtimeThread realtime;
        for (int i = 0; i < 8; ++i) {
            rig.graph->process(ProcessContext{i * 256, 256});
        }
        rig.node->setBypass(true);
        rig.graph->process(ProcessContext{8 * 256, 256});
    }
    CHECK(siann::rt::allocationViolations() == before);
    CHECK(plugin.calls.load() == 8);
}

TEST_CASE("A mono PluginNode feeds the instance one channel", "[graph][plugin]") {
    DoublePlugin plugin(0, 1.0f);
    Rig rig = build(plugin, true, 1);
    rig.graph->process(ProcessContext{0, 64});
    CHECK(rig.graph->outputChannels() == 1);
    CHECK(rig.graph->output().channel(0)[0] == 0.25f);
}

// m4-crash-recovery: plugin.set_parameter reaches a CLAP instance as a parameter
// event at the start of the node's next block (spec, Protocol v0 item 20). The
// driver calls setParameter on the audio thread between blocks.

TEST_CASE("A parameter change reaches the instance as one event of the next block", "[graph][plugin][param]") {
    DoublePlugin plugin;
    Rig rig = build(plugin);
    rig.graph->setParameter(rig.slot, 7, 0.75, 0);
    rig.graph->process(ProcessContext{0, 256});
    REQUIRE(plugin.receivedCount == 1);
    const siann::host::BlockEvent& event = plugin.received[0];
    CHECK(event.kind == siann::host::BlockEventKind::parameterValue);
    CHECK(event.data0 == 7u);
    CHECK(event.value == 0.75);
    CHECK(event.sampleOffset == 0);
    rig.graph->process(ProcessContext{256, 256});
    CHECK(plugin.receivedCount == 0);
    CHECK(rig.node->droppedParameters() == 0);
}

TEST_CASE("The latest of two values for one parameter wins", "[graph][plugin][param]") {
    DoublePlugin plugin;
    Rig rig = build(plugin);
    rig.graph->setParameter(rig.slot, 3, 0.2, 0);
    rig.graph->setParameter(rig.slot, 5, 0.4, 0);
    rig.graph->setParameter(rig.slot, 3, 0.9, 0);
    rig.graph->process(ProcessContext{0, 256});
    REQUIRE(plugin.receivedCount == 2);
    CHECK(plugin.received[0].data0 == 3u);
    CHECK(plugin.received[0].value == 0.9);
    CHECK(plugin.received[1].data0 == 5u);
    CHECK(plugin.received[1].value == 0.4);
}

TEST_CASE("Every parameter set while no block runs waits for the next one: the latest per parameter, no allocation",
          "[graph][plugin][param][rt]") {
    // More parameters than a fixed queue would hold (Surge XT has hundreds), all set
    // while the transport is stopped: none is lost (spec, Protocol v0 item 20).
    constexpr std::uint32_t count = 300;
    DoublePlugin plugin;
    plugin.setParameterCount(count);
    Rig rig = build(plugin);
    CHECK(rig.node->pendingParameterCapacity() == count);
    const auto before = siann::rt::allocationViolations();
    {
        siann::rt::ScopedRealtimeThread realtime;
        for (std::uint32_t index = 0; index < count; ++index) {
            rig.graph->setParameter(rig.slot, index, 0.1, 0);
        }
        rig.graph->setParameter(rig.slot, 0, 0.6, 0);
        rig.graph->setParameter(rig.slot, count - 1, 0.7, 0);
        rig.graph->process(ProcessContext{0, 256});
    }
    CHECK(siann::rt::allocationViolations() == before);
    REQUIRE(plugin.receivedCount == count);
    CHECK(plugin.received[0].data0 == 0u);
    CHECK(plugin.received[0].value == 0.6);
    CHECK(plugin.received[count - 1].data0 == count - 1);
    CHECK(plugin.received[count - 1].value == 0.7);
    CHECK(rig.node->droppedParameters() == 0);
    // Delivered: the next block carries only what was set since.
    rig.graph->setParameter(rig.slot, 5, 0.3, 0);
    rig.graph->process(ProcessContext{256, 256});
    REQUIRE(plugin.receivedCount == 1);
    CHECK(plugin.received[0].data0 == 5u);
    CHECK(plugin.received[0].value == 0.3);
}

TEST_CASE("An index past the instance's parameter list at construction is counted, never stored",
          "[graph][plugin][param]") {
    DoublePlugin plugin;
    plugin.setParameterCount(4);
    Rig rig = build(plugin);
    CHECK(rig.node->pendingParameterCapacity() == 4);
    rig.graph->setParameter(rig.slot, 4, 0.5, 0);
    rig.graph->setParameter(rig.slot, 3, 0.5, 0);
    rig.graph->process(ProcessContext{0, 256});
    REQUIRE(plugin.receivedCount == 1);
    CHECK(plugin.received[0].data0 == 3u);
    CHECK(rig.node->droppedParameters() == 1);
}

TEST_CASE("A bypassed node keeps a parameter change for the next processed block", "[graph][plugin][param]") {
    DoublePlugin plugin;
    Rig rig = build(plugin);
    rig.node->setBypass(true);
    rig.graph->setParameter(rig.slot, 2, 0.5, 0);
    rig.graph->process(ProcessContext{0, 256});
    CHECK(plugin.calls.load() == 0);
    rig.node->setBypass(false);
    rig.graph->process(ProcessContext{256, 256});
    REQUIRE(plugin.receivedCount == 1);
    CHECK(plugin.received[0].data0 == 2u);
    CHECK(plugin.received[0].value == 0.5);
}

// m6a-precision (architecture spec, "Automation", "Precision contract", M6a
// amendments 2): a lane on a plugin parameter reaches the instance as
// parameterValue events. Expectations come from the lane's points and the block
// grid alone: one event at offset 0 per block with the lane's value at the
// block's first compensated sample, and, for a sample-accurate instance, one at
// the offset of every point strictly inside the block with that point's value.

namespace {

struct LanePoint {
    std::int64_t position;
    std::int32_t millionths;
};

// The lane's closed form at frame t (linear between points, held outside them).
double laneValue(const std::vector<LanePoint>& points, std::int64_t t) {
    if (t <= points.front().position) {
        return points.front().millionths / 1e6;
    }
    for (std::size_t i = 1; i < points.size(); ++i) {
        const LanePoint& a = points[i - 1];
        const LanePoint& b = points[i];
        if (t <= b.position) {
            const double v0 = a.millionths / 1e6;
            const double v1 = b.millionths / 1e6;
            return v0 + (v1 - v0) * static_cast<double>(t - a.position) / static_cast<double>(b.position - a.position);
        }
    }
    return points.back().millionths / 1e6;
}

struct Expected {
    int offset;
    std::uint32_t index;
    double value;
};

std::vector<Expected> expectedEvents(const std::vector<LanePoint>& points, std::uint32_t index, std::int64_t start,
                                     int frames, bool sampleAccurate) {
    std::vector<Expected> out{{0, index, laneValue(points, start)}};
    if (sampleAccurate) {
        for (const LanePoint& p : points) {
            if (p.position > start && p.position < start + frames) {
                out.push_back({static_cast<int>(p.position - start), index, p.millionths / 1e6});
            }
        }
    }
    return out;
}

ParameterLane parameterLane(std::uint32_t index, const std::vector<LanePoint>& points) {
    std::vector<AutomationPoint> curve;
    for (const LanePoint& p : points) {
        curve.push_back({p.position, p.millionths});
    }
    return ParameterLane{index, AutomationCurve(curve, AutomationDomain::normalized)};
}

// source -> [FakeLatency(latency)] -> plugin with the lanes.
struct LaneRig {
    std::unique_ptr<PreparedGraph> graph;
    PluginNode* node = nullptr;
    NodeId slot = 0;
};

LaneRig buildLanes(DoublePlugin& plugin, std::vector<ParameterLane> lanes, int maxBlock, std::int64_t latency = 0) {
    GraphBuilder b;
    NodeId from = b.add(std::make_unique<ConstantNode>(2), "source");
    if (latency > 0) {
        const NodeId delay = b.add(std::make_unique<FakeLatencyNode>(2, latency), "delay");
        b.connect(from, delay);
        from = delay;
    }
    auto node = std::make_unique<PluginNode>(plugin, 2, 48'000, false, &fakeNow);
    node->setLanes(std::move(lanes));
    PluginNode* raw = node.get();
    const NodeId slot = b.add(std::move(node), "plugin");
    b.connect(from, slot);
    b.setOutput(slot);
    return {std::move(b).compile(maxBlock), raw, slot};
}

void checkReceived(const DoublePlugin& plugin, std::vector<Expected> expected) {
    std::sort(expected.begin(), expected.end(), [](const Expected& a, const Expected& b) {
        return a.offset != b.offset ? a.offset < b.offset : a.index < b.index;
    });
    REQUIRE(plugin.receivedCount == expected.size());
    for (std::size_t i = 0; i < expected.size(); ++i) {
        INFO("event " << i);
        const siann::host::BlockEvent& got = plugin.received[i];
        CHECK(got.kind == siann::host::BlockEventKind::parameterValue);
        CHECK(got.sampleOffset == expected[i].offset);
        CHECK(got.data0 == expected[i].index);
        CHECK(std::abs(got.value - expected[i].value) < 1e-12);
    }
}

}  // namespace

TEST_CASE("A plugin lane's points reach a sample-accurate instance at their offsets, a block-accurate one at offset 0",
          "[graph][plugin][automation][precision]") {
    // A step at n (points n - 1 and n), then a ramp and a second step inside one block.
    const std::int64_t n = 5'000;
    const std::vector<LanePoint> points{{n - 1, 250'000}, {n, 750'000}, {n + 30, 500'000}, {n + 31, 1'000'000}};
    for (const bool sampleAccurate : {true, false}) {
        for (const int block : {64, 256, 1024}) {
            for (const std::int64_t latency : {std::int64_t{0}, std::int64_t{37}}) {
                // A start off the block grid, and blocks that end on n, on n - 1 and inside.
                for (const std::int64_t start : {std::int64_t{3'333}, n - 2 * block, n - 2 * block + 1,
                                                 n - block - 1 + latency}) {
                    INFO("sampleAccurate " << sampleAccurate << " block " << block << " latency " << latency
                                           << " start " << start);
                    DoublePlugin plugin;
                    plugin.sampleAccurate = sampleAccurate;
                    LaneRig rig = buildLanes(plugin, {parameterLane(3, points)}, block, latency);
                    for (std::int64_t at = start; at < n + 2 * block; at += block) {
                        rig.graph->process(ProcessContext{at, block});
                        // The node evaluates at the timeline position of the audio it processes.
                        checkReceived(plugin, expectedEvents(points, 3, at - latency, block, sampleAccurate));
                    }
                }
            }
        }
    }
}

TEST_CASE("A step on a block's last sample and on the next block's first lands on its own sample",
          "[graph][plugin][automation][precision]") {
    DoublePlugin plugin;
    plugin.sampleAccurate = true;
    // Points at 255 (the last sample of block 0) and 256 (the first of block 1).
    const std::vector<LanePoint> points{{0, 0}, {255, 400'000}, {256, 900'000}};
    LaneRig rig = buildLanes(plugin, {parameterLane(0, points)}, 256);
    rig.graph->process(ProcessContext{0, 256});
    checkReceived(plugin, {{0, 0, 0.0}, {255, 0, 0.4}});
    rig.graph->process(ProcessContext{256, 256});
    checkReceived(plugin, {{0, 0, 0.9}});
}

TEST_CASE("Two lanes on one instance interleave in offset order; a live value goes first, except on a laned parameter",
          "[graph][plugin][automation][precision]") {
    DoublePlugin plugin;
    plugin.sampleAccurate = true;
    LaneRig rig = buildLanes(plugin,
                             {parameterLane(5, {{0, 100'000}, {100, 200'000}}),
                              parameterLane(2, {{0, 300'000}, {50, 400'000}, {150, 600'000}})},
                             256);
    rig.graph->setParameter(rig.slot, 9, 0.125, 0);  // not laned: delivered at offset 0
    rig.graph->setParameter(rig.slot, 5, 0.875, 0);  // laned: the lane's value is what is heard
    rig.graph->process(ProcessContext{0, 256});
    checkReceived(plugin, {{0, 9, 0.125}, {0, 5, 0.1}, {0, 2, 0.3}, {100, 5, 0.2}, {50, 2, 0.4}, {150, 2, 0.6}});
}

TEST_CASE("A lane on a parameter index past the instance's list and an empty lane send nothing",
          "[graph][plugin][automation][precision]") {
    DoublePlugin plugin;
    plugin.sampleAccurate = true;
    plugin.setParameterCount(4);
    std::vector<ParameterLane> lanes;
    lanes.push_back(parameterLane(9, {{0, 500'000}}));
    lanes.push_back(ParameterLane{1, AutomationCurve{}});
    LaneRig rig = buildLanes(plugin, std::move(lanes), 256);
    rig.graph->process(ProcessContext{0, 256});
    CHECK(plugin.receivedCount == 0);
}

TEST_CASE("Past the node's room for point events in a block, the next block's start carries the lane's value",
          "[graph][plugin][automation][precision]") {
    DoublePlugin plugin;
    plugin.sampleAccurate = true;
    // 2000 points inside one 2048-frame block, alternating 0.2 and 0.8, the last
    // at 2000 (0.8 = 2000 is even).
    std::vector<LanePoint> points;
    for (std::int64_t i = 1; i <= 2'000; ++i) {
        points.push_back({i, i % 2 == 0 ? 800'000 : 200'000});
    }
    LaneRig rig = buildLanes(plugin, {parameterLane(0, points)}, 2'048);
    rig.graph->process(ProcessContext{0, 2'048});
    // One offset-0 event and kMaxLanePointEventsPerBlock point events: the first points, in order.
    REQUIRE(plugin.receivedCount == 1 + kMaxLanePointEventsPerBlock);
    CHECK(plugin.received[0].sampleOffset == 0);
    for (std::size_t i = 1; i <= kMaxLanePointEventsPerBlock; ++i) {
        CHECK(plugin.received[i].sampleOffset == static_cast<int>(i));
    }
    rig.graph->process(ProcessContext{2'048, 2'048});
    checkReceived(plugin, {{0, 0, 0.8}});
}

TEST_CASE("A PluginNode with lanes allocates nothing while processing", "[graph][plugin][automation][precision][rt]") {
    for (const bool sampleAccurate : {true, false}) {
        DoublePlugin plugin;
        plugin.sampleAccurate = sampleAccurate;
        std::vector<LanePoint> points;
        for (std::int64_t i = 0; i < 4'000; i += 3) {
            points.push_back({i, static_cast<std::int32_t>((i * 997) % 1'000'001)});
        }
        LaneRig rig = buildLanes(plugin, {parameterLane(0, points), parameterLane(1, {{10, 0}, {900, 1'000'000}})}, 256);
        const auto before = siann::rt::allocationViolations();
        {
            siann::rt::ScopedRealtimeThread realtime;
            for (int i = 0; i < 20; ++i) {
                rig.graph->setParameter(rig.slot, 2, 0.5, 0);
                rig.graph->process(ProcessContext{i * 256, 256});
            }
        }
        CHECK(siann::rt::allocationViolations() == before);
        CHECK(plugin.calls.load() == 20);
    }
}

// m6c-sidechain (spec, "Channels and I/O" and "siann-host"): a node given a key
// port has a second input port and hands it to the instance as the key.
namespace {

Rig buildKeyed(DoublePlugin& plugin, int keyChannels) {
    GraphBuilder b;
    const NodeId main = b.add(std::make_unique<ConstantNode>(2), "main");
    const NodeId key = b.add(std::make_unique<ConstantNode>(2), "key");
    auto node = std::make_unique<PluginNode>(plugin, 2, 48'000, false, &fakeNow);
    node->setKeyChannels(keyChannels);
    PluginNode* raw = node.get();
    const NodeId slot = b.add(std::move(node), "plugin");
    b.connect(main, slot);
    if (keyChannels > 0) {
        b.connect(key, slot, 1);
    }
    b.setOutput(slot);
    return {std::move(b).compile(256), raw, slot};
}

}  // namespace

TEST_CASE("A keyed PluginNode has a second input port and passes it to the instance as the key",
          "[graph][plugin][sidechain]") {
    DoublePlugin plugin(0, 1.0f);
    plugin.keyed = true;
    Rig rig = buildKeyed(plugin, 2);
    CHECK(rig.node->inputPorts() == std::vector<int>{2, 2});
    CHECK(rig.node->keyChannels() == 2);
    rig.graph->process(ProcessContext{0, 256});
    CHECK(plugin.lastKeyChannels.load() == 2);
    // Main minus key, the same constant: silence.
    for (int c = 0; c < 2; ++c) {
        CHECK(std::all_of(rig.graph->output().channel(c), rig.graph->output().channel(c) + 256,
                          [](float s) { return s == 0.0f; }));
    }
}

TEST_CASE("A keyed PluginNode's bypass copies the main input only", "[graph][plugin][sidechain]") {
    DoublePlugin plugin(0, 1.0f);
    plugin.keyed = true;
    Rig rig = buildKeyed(plugin, 2);
    rig.node->setBypass(true);
    rig.graph->process(ProcessContext{0, 256});
    CHECK(plugin.calls.load() == 0);
    CHECK(rig.graph->output().channel(0)[7] == 0.25f);
    CHECK(rig.graph->output().channel(1)[7] == 0.5f);
}

TEST_CASE("A PluginNode without a key keeps one port and hands the instance no key", "[graph][plugin][sidechain]") {
    DoublePlugin plugin(0, 1.0f);
    plugin.keyed = true;
    Rig rig = buildKeyed(plugin, 0);
    CHECK(rig.node->inputPorts() == std::vector<int>{2});
    CHECK(rig.node->keyChannels() == 0);
    rig.graph->process(ProcessContext{0, 256});
    CHECK(plugin.lastKeyChannels.load() == 0);
    CHECK(rig.graph->output().channel(0)[7] == 0.25f);
}

TEST_CASE("A keyed PluginNode does not allocate while processing", "[graph][plugin][sidechain][rt]") {
    DoublePlugin plugin(16);
    plugin.keyed = true;
    Rig rig = buildKeyed(plugin, 2);
    const auto before = siann::rt::allocationViolations();
    {
        siann::rt::ScopedRealtimeThread realtime;
        for (int i = 0; i < 8; ++i) {
            rig.graph->process(ProcessContext{i * 256, 256});
        }
    }
    CHECK(siann::rt::allocationViolations() == before);
}

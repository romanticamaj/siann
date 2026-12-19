// m6a-write-passes (architecture spec, "Automation", Write modes, item 6, and
// "Queues": automationOutbox, passInbox): the audio thread captures an open
// pass's parameter value at its first block and then on change, at the timeline
// position of the audio the node processes, ends a pass on close, transport
// stop, locate and cycle wrap with its final value and an end marker that always
// fit, captures nothing while stopped and allocates nothing.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <memory>
#include <vector>

#include "siann/graph/graph.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/host/manual_audio_device.hpp"
#include "siann/realtime/graph_driver.hpp"
#include "siann/rt/realtime_thread.hpp"

using namespace siann;
using graph::TrackFaderNode;
using realtime::AutomationRecord;
using realtime::GraphDriver;
using realtime::ParamChange;
using realtime::PassAction;
using realtime::PassCommand;
using realtime::PassEnd;

namespace {

constexpr int kBlock = 64;
constexpr std::uint32_t kGain = TrackFaderNode::kGainMilliDb;

class ConstantNode final : public graph::Node {
public:
    int outputChannels() const override { return 2; }
    void process(const graph::ProcessContext& context, std::span<const graph::AudioBufferView>,
                 const graph::AudioBufferView& output) noexcept override {
        for (int c = 0; c < 2; ++c) {
            for (int i = 0; i < context.frames; ++i) {
                output.channel(c)[i] = 1.0f;
            }
        }
    }
};

// constant -> [latency] -> fader -> output. The fader is the last node.
std::unique_ptr<graph::PreparedGraph> faderGraph(std::int32_t gainMilliDb, std::int64_t latency = 0) {
    graph::GraphBuilder b;
    graph::NodeId previous = b.add(std::make_unique<ConstantNode>(), "source");
    if (latency > 0) {
        const graph::NodeId delay = b.add(std::make_unique<graph::FakeLatencyNode>(2, latency), "latency");
        b.connect(previous, delay);
        previous = delay;
    }
    const graph::NodeId fader = b.add(std::make_unique<TrackFaderNode>(2, gainMilliDb, 0, false), "fader");
    b.connect(previous, fader);
    b.setOutput(fader);
    return std::move(b).compile(kBlock);
}

host::AudioDeviceConfig config() {
    host::AudioDeviceConfig c;
    c.sampleRate = 48'000;
    c.bufferFrames = kBlock;
    c.outputChannels = 2;
    return c;
}

GraphDriver::Options options(std::size_t automationCapacity = GraphDriver::kDefaultAutomationCapacity) {
    GraphDriver::Options o{kBlock, std::chrono::milliseconds(500), GraphDriver::kDefaultMeterCapacity, {}};
    o.automationCapacity = automationCapacity;
    return o;
}

struct Rig {
    GraphDriver driver;
    host::ManualAudioDevice device;
    std::uint64_t epoch = 0;
    graph::NodeId fader = 1;

    explicit Rig(std::int64_t latency = 0, std::size_t capacity = GraphDriver::kDefaultAutomationCapacity,
                 int warmBlocks = 4)
        : driver(options(capacity)) {
        epoch = driver.publish(faderGraph(0, latency));
        fader = latency > 0 ? 2 : 1;
        driver.play();
        driver.start(device, config());
        device.pump(warmBlocks);  // the playhead is at warmBlocks * kBlock
    }
    ~Rig() { driver.stop(); }

    void pump(int blocks) {
        device.pump(blocks);
        driver.poll();
    }
    bool open(std::uint32_t passId) {
        return driver.pushPass(PassCommand{passId, epoch, fader, kGain, PassAction::open});
    }
    bool close(std::uint32_t passId) {
        return driver.pushPass(PassCommand{passId, epoch, fader, kGain, PassAction::close});
    }
    void set(double milliDb) { REQUIRE(driver.pushParam(ParamChange{epoch, fader, kGain, milliDb, 0})); }
    std::vector<AutomationRecord> drain() {
        std::vector<AutomationRecord> out;
        AutomationRecord record;
        while (driver.popAutomation(record)) {
            out.push_back(record);
        }
        return out;
    }
};

bool isValue(const AutomationRecord& r, std::int64_t sample, double value) {
    return !r.end && r.sample == sample && r.value == value;
}

bool isEnd(const AutomationRecord& r, std::int64_t lastFrame, PassEnd reason) {
    return r.end && r.sample == lastFrame && r.reason == reason;
}

}  // namespace

TEST_CASE("An open pass records at its first block and then only on change; close ends it with the final value",
          "[realtime][automation][capture]") {
    Rig rig;
    REQUIRE(rig.open(7));
    rig.pump(1);  // block at 256
    rig.pump(3);  // unchanged: nothing
    rig.set(-6'000);
    rig.pump(1);  // block at 512
    std::vector<AutomationRecord> records = rig.drain();
    REQUIRE(records.size() == 2);
    CHECK(isValue(records[0], 256, 0.0));
    CHECK(records[0].passId == 7);
    CHECK(isValue(records[1], 512, -6'000.0));
    CHECK(records[1].pass == records[0].pass);

    REQUIRE(rig.close(7));
    rig.pump(2);
    records = rig.drain();
    REQUIRE(records.size() == 2);
    // The last frame the pass processed is the last of the block at 512.
    CHECK(isValue(records[0], 575, -6'000.0));
    CHECK(isEnd(records[1], 575, PassEnd::closed));
    CHECK(records[1].dropped == 0);
    rig.pump(2);
    CHECK(rig.drain().empty());
}

TEST_CASE("A record's sample is blockStart minus the node's arrival latency, not below 0",
          "[realtime][automation][capture]") {
    Rig rig(100, GraphDriver::kDefaultAutomationCapacity, 0);
    REQUIRE(rig.open(1));
    rig.pump(1);  // block at 0: -100 -> 0
    rig.pump(1);  // block at 64
    rig.set(-1'000);
    rig.pump(1);  // block at 128: 28
    rig.set(-2'000);
    rig.pump(1);  // block at 192: 92
    const std::vector<AutomationRecord> records = rig.drain();
    REQUIRE(records.size() == 3);
    CHECK(isValue(records[0], 0, 0.0));
    CHECK(isValue(records[1], 28, -1'000.0));
    CHECK(isValue(records[2], 92, -2'000.0));
}

TEST_CASE("A transport stop ends the pass; nothing is captured while stopped; a restart begins the next pass",
          "[realtime][automation][capture]") {
    Rig rig;
    REQUIRE(rig.open(3));
    rig.pump(2);  // blocks at 256 and 320
    rig.driver.pause();
    rig.pump(3);
    std::vector<AutomationRecord> records = rig.drain();
    REQUIRE(records.size() == 3);
    CHECK(isValue(records[0], 256, 0.0));
    CHECK(isValue(records[1], 383, 0.0));
    CHECK(isEnd(records[2], 383, PassEnd::stopped));
    const std::uint32_t first = records[0].pass;

    rig.set(-3'000);  // while stopped: no record
    rig.pump(4);
    CHECK(rig.drain().empty());

    rig.driver.play();
    rig.pump(1);  // the playhead stayed at 384
    records = rig.drain();
    REQUIRE(records.size() == 1);
    CHECK(isValue(records[0], 384, -3'000.0));
    CHECK(records[0].pass != first);

    // The device stops: the control side ends the pass itself.
    rig.driver.stop();
    records = rig.drain();
    REQUIRE(records.size() == 2);
    CHECK(isValue(records[0], 447, -3'000.0));
    CHECK(isEnd(records[1], 447, PassEnd::stopped));
}

TEST_CASE("A pass opened while stopped captures nothing until the transport rolls", "[realtime][automation][capture]") {
    Rig rig;
    rig.driver.pause();
    rig.pump(1);
    REQUIRE(rig.open(4));
    rig.pump(5);
    CHECK(rig.drain().empty());
    REQUIRE(rig.close(4));
    rig.pump(1);
    // No pass ever ran: one end marker with pass 0 says the entry is gone.
    const std::vector<AutomationRecord> records = rig.drain();
    REQUIRE(records.size() == 1);
    CHECK(records[0].end);
    CHECK(records[0].pass == 0);
    CHECK(records[0].reason == PassEnd::closed);
}

TEST_CASE("A locate and a cycle wrap end the pass at the last frame before the jump and start the next",
          "[realtime][automation][capture]") {
    Rig rig;
    REQUIRE(rig.open(5));
    rig.pump(1);  // 256
    REQUIRE(rig.driver.pushLocate(realtime::TransportCommand{1, 10'000, false}));
    rig.pump(1);  // the duck renders 320..383, then the playhead jumps
    rig.pump(1);  // 10000
    std::vector<AutomationRecord> records = rig.drain();
    REQUIRE(records.size() == 4);
    CHECK(isValue(records[0], 256, 0.0));
    CHECK(isValue(records[1], 383, 0.0));
    CHECK(isEnd(records[2], 383, PassEnd::located));
    CHECK(isValue(records[3], 10'000, 0.0));
    CHECK(records[3].pass != records[0].pass);

    // A cycle from 10000 to 10100: the block at 10064 renders 36 frames, wraps
    // and renders 28 from 10000.
    REQUIRE(rig.driver.pushCycle(realtime::CycleCommand{true, 10'000, 10'100, 2}));
    rig.pump(1);
    records = rig.drain();
    REQUIRE(records.size() == 3);
    CHECK(isValue(records[0], 10'099, 0.0));
    CHECK(isEnd(records[1], 10'099, PassEnd::wrapped));
    CHECK(isValue(records[2], 10'000, 0.0));
    CHECK(records[2].pass != records[1].pass);
}

TEST_CASE("With a small outbox the final value and the end marker still arrive and the dropped count is reported",
          "[realtime][automation][capture]") {
    Rig rig(0, 8);
    REQUIRE(rig.open(9));
    int captures = 0;
    for (int b = 0; b < 20; ++b) {
        rig.set(-100.0 * (b + 1));
        rig.pump(1);
        ++captures;
    }
    REQUIRE(rig.close(9));
    rig.pump(1);
    const std::vector<AutomationRecord> records = rig.drain();
    REQUIRE(records.size() >= 2);
    REQUIRE(records.size() <= 8);
    const AutomationRecord& last = records.back();
    const AutomationRecord& final = records[records.size() - 2];
    CHECK(last.end);
    CHECK(last.reason == PassEnd::closed);
    CHECK_FALSE(final.end);
    CHECK(final.value == -2'000.0);  // the newest value
    CHECK(final.sample == last.sample);
    CHECK(last.dropped > 0);
    // Every captured value was either queued or counted as dropped; the final
    // value is the end's own record.
    CHECK(static_cast<std::uint64_t>(records.size() - 2) + last.dropped == static_cast<std::uint64_t>(captures));
}

TEST_CASE("Capturing, ending and restarting passes allocates nothing on the audio thread",
          "[realtime][automation][capture][rt]") {
    Rig rig;
    const auto before = rt::allocationViolations();
    REQUIRE(rig.open(1));
    REQUIRE(rig.open(2));
    rig.pump(2);
    rig.set(-500);
    rig.pump(2);
    rig.driver.pause();
    rig.pump(2);
    rig.driver.play();
    REQUIRE(rig.driver.pushCycle(realtime::CycleCommand{true, 256, 700, 1}));
    rig.pump(12);
    REQUIRE(rig.close(1));
    rig.pump(1);
    CHECK(rt::allocationViolations() == before);
    CHECK_FALSE(rig.drain().empty());
}

TEST_CASE("A pass opened for a graph still in flight binds to that graph's node; a rebind follows a new graph",
          "[realtime][automation][capture]") {
    Rig rig;
    // Graph B puts its fader at slot 2 and at -9 dB.
    const std::uint64_t b = rig.driver.publish(faderGraph(-9'000, 32));
    REQUIRE(rig.driver.transitionInFlight());
    REQUIRE(rig.driver.pushPass(PassCommand{11, b, 2, kGain, PassAction::open}));
    rig.pump(1);  // the duck of graph A: the command waits for B
    CHECK(rig.drain().empty());
    rig.pump(1);  // B is live: block at 320, B's fader 32 frames behind
    std::vector<AutomationRecord> records = rig.drain();
    REQUIRE(records.size() == 1);
    CHECK(isValue(records[0], 288, -9'000.0));

    // A pass bound to B stops capturing on graph C until its rebind arrives.
    const std::uint64_t c = rig.driver.publish(faderGraph(-12'000));
    rig.pump(2);  // duck B (B's last capture is unchanged), then C live: unbound
    CHECK(rig.drain().empty());
    REQUIRE(rig.driver.pushPass(PassCommand{11, c, 1, kGain, PassAction::rebind}));
    rig.pump(1);  // block at 512 on C
    records = rig.drain();
    REQUIRE(records.size() == 1);
    CHECK(isValue(records[0], 512, -12'000.0));
}

// ---- the decisions of 2026-12-19 ----------------------------------------------

TEST_CASE("A stop, a locate and a wrap each push the value changed since the last capture",
          "[realtime][automation][capture]") {
    Rig rig;
    REQUIRE(rig.open(1));
    rig.pump(1);  // 256
    rig.set(-1'000);
    rig.driver.pause();
    rig.pump(1);  // the stop is seen with the new value in the inbox
    std::vector<AutomationRecord> records = rig.drain();
    REQUIRE(records.size() == 3);
    CHECK(isValue(records[1], 319, -1'000.0));
    CHECK(isEnd(records[2], 319, PassEnd::stopped));

    rig.driver.play();
    REQUIRE(rig.driver.pushLocate(realtime::TransportCommand{1, 10'000, false}));
    rig.set(-2'000);
    rig.pump(2);
    records = rig.drain();
    REQUIRE(records.size() >= 3);
    CHECK(records[1].value == -2'000.0);
    CHECK(isEnd(records[2], 383, PassEnd::located));

    REQUIRE(rig.driver.pushCycle(realtime::CycleCommand{true, 10'000, 10'100, 2}));
    rig.set(-3'000);
    rig.pump(1);  // 10064: captured, 36 frames, then the wrap
    records = rig.drain();
    REQUIRE(records.size() == 4);
    CHECK(isValue(records[0], 10'064, -3'000.0));
    CHECK(isValue(records[1], 10'099, -3'000.0));
    CHECK(isEnd(records[2], 10'099, PassEnd::wrapped));
    CHECK(isValue(records[3], 10'000, -3'000.0));
}

TEST_CASE("A stop wins over a locate that follows it before the next callback", "[realtime][automation][capture]") {
    Rig rig;
    REQUIRE(rig.open(2));
    rig.pump(1);  // 256
    rig.set(-4'000);
    rig.driver.pause();
    REQUIRE(rig.driver.pushLocate(realtime::TransportCommand{1, 0, false}));
    rig.pump(1);
    const std::vector<AutomationRecord> records = rig.drain();
    REQUIRE(records.size() == 3);
    CHECK(isValue(records[1], 319, -4'000.0));  // the value sent before the stop
    CHECK(isEnd(records[2], 319, PassEnd::stopped));
}

TEST_CASE("A value record carries how many values the pending slot replaced before it",
          "[realtime][automation][capture]") {
    Rig rig(0, 8);
    REQUIRE(rig.open(9));
    for (int b = 0; b < 12; ++b) {
        rig.set(-100.0 * (b + 1));
        rig.pump(1);
    }
    std::vector<AutomationRecord> records = rig.drain();
    for (const AutomationRecord& record : records) {
        CHECK(record.dropped == 0);  // queued as they came
    }
    const std::size_t queued = records.size();
    rig.pump(1);  // room again: the pending value goes out
    records = rig.drain();
    REQUIRE(records.size() == 1);
    CHECK(records[0].value == -1'200.0);
    CHECK(records[0].dropped >= 1);
    CHECK(queued + records.size() + records[0].dropped == 12);
    REQUIRE(rig.close(9));
    rig.pump(1);
    records = rig.drain();
    REQUIRE(records.size() == 2);
    CHECK(records[0].dropped == 0);
    CHECK(records[1].dropped == 12 - queued - 1);  // the marker: the pass's total
}

TEST_CASE("The final value that supersedes a pending one carries the dropped count", "[realtime][automation][capture]") {
    Rig rig(0, 8);
    REQUIRE(rig.open(9));
    for (int b = 0; b < 12; ++b) {
        rig.set(-100.0 * (b + 1));
        rig.pump(1);
    }
    REQUIRE(rig.close(9));
    rig.pump(1);
    const std::vector<AutomationRecord> records = rig.drain();
    REQUIRE(records.size() >= 2);
    CHECK(records[records.size() - 2].dropped >= 1);
    CHECK(records.back().dropped == records[records.size() - 2].dropped);
}

TEST_CASE("Final values and end markers that find the outbox full are sent once it has room",
          "[realtime][automation][capture]") {
    // Two entries, 8 slots: a wrap and a stop before a drain need more than the reserve.
    Rig rig(0, 8);
    REQUIRE(rig.open(1));
    REQUIRE(rig.open(2));
    for (int b = 0; b < 8; ++b) {
        rig.set(-100.0 * (b + 1));
        rig.pump(1);
    }
    REQUIRE(rig.driver.pushLocate(realtime::TransportCommand{1, 10'000, false}));
    rig.pump(3);
    rig.driver.pause();
    rig.pump(2);
    REQUIRE(rig.close(1));
    REQUIRE(rig.close(2));
    rig.pump(1);
    std::vector<AutomationRecord> records;
    for (int b = 0; b < 8; ++b) {
        for (const AutomationRecord& record : rig.drain()) {
            records.push_back(record);
        }
        rig.pump(1);
    }
    for (const std::uint32_t id : {1u, 2u}) {
        INFO("entry " << id);
        std::vector<AutomationRecord> mine;
        for (const AutomationRecord& record : records) {
            if (record.passId == id) {
                mine.push_back(record);
            }
        }
        REQUIRE_FALSE(mine.empty());
        CHECK(mine.back().end);
        CHECK(mine.back().reason == PassEnd::closed);  // the entry is known to be gone
        // Every pass that has a value has its end, right after a value at its last frame.
        for (std::size_t i = 0; i < mine.size(); ++i) {
            if (mine[i].end && mine[i].pass != 0) {
                REQUIRE(i > 0);
                CHECK_FALSE(mine[i - 1].end);
                CHECK(mine[i - 1].pass == mine[i].pass);
                CHECK(mine[i - 1].sample == mine[i].sample);
            }
            if (!mine[i].end) {
                CHECK(std::any_of(mine.begin(), mine.end(), [&](const AutomationRecord& r) {
                    return r.end && r.pass == mine[i].pass;
                }));
            }
        }
    }
}

TEST_CASE("A full outbox, a locate and a wrap allocate nothing on the audio thread",
          "[realtime][automation][capture][rt]") {
    Rig rig(0, 8);
    const auto before = rt::allocationViolations();
    REQUIRE(rig.open(1));
    REQUIRE(rig.open(2));
    for (int b = 0; b < 10; ++b) {
        rig.set(-100.0 * b);
        rig.pump(1);
    }
    REQUIRE(rig.driver.pushLocate(realtime::TransportCommand{1, 10'000, false}));
    rig.pump(3);
    REQUIRE(rig.driver.pushCycle(realtime::CycleCommand{true, 10'000, 10'100, 2}));
    rig.pump(6);
    CHECK_FALSE(rig.drain().empty());
    rig.pump(2);
    REQUIRE(rig.close(1));
    rig.pump(2);
    CHECK(rt::allocationViolations() == before);
}

TEST_CASE("A lane table sets its parameters in the block that swaps its curves, between the changes around it",
          "[realtime][automation][lanes]") {
    Rig rig;
    const auto nextBlock = [&] {
        std::vector<float> out;
        rig.device.pump(1, &out);
        rig.driver.poll();
        return out;
    };
    REQUIRE(rig.driver.pushParam(ParamChange{rig.epoch, rig.fader, TrackFaderNode::kGainOverride,
                                             TrackFaderNode::kOverrideTrim, 0}));
    rig.set(-3'000);
    rig.pump(1);
    // Pushed before the table: applied before it. After it: after.
    rig.set(-20'000);
    auto table = std::make_unique<realtime::LaneTable>();
    table->epoch = rig.epoch;
    graph::FaderLanes lanes;
    table->entries.emplace_back(rig.fader, std::move(lanes));
    table->params.push_back({rig.fader, kGain, -1'000.0});
    table->params.push_back({rig.fader, TrackFaderNode::kGainOverride, TrackFaderNode::kOverrideOff});
    REQUIRE(rig.driver.swapLanes(std::move(table)));
    std::vector<float> out = nextBlock();
    const auto gain = [](double milliDb) { return static_cast<float>(std::pow(10.0, milliDb / 20'000.0)); };
    CHECK(std::all_of(out.begin(), out.end(), [&](float v) { return std::abs(v - gain(-1'000)) < 1e-4f; }));
    double value = 0.0;
    REQUIRE(rig.driver.liveGraph()->parameterValue(rig.fader, TrackFaderNode::kGainOverride, value));
    CHECK(value == TrackFaderNode::kOverrideOff);

    table = std::make_unique<realtime::LaneTable>();
    table->epoch = rig.epoch;
    table->params.push_back({rig.fader, kGain, -1'000.0});
    REQUIRE(rig.driver.swapLanes(std::move(table)));
    rig.set(-12'000);  // newer than the table
    out = nextBlock();
    CHECK(std::all_of(out.begin(), out.end(), [&](float v) { return std::abs(v - gain(-12'000)) < 1e-4f; }));
    CHECK(rig.driver.laneSwapsDone() == 2);
}

TEST_CASE("A value pushed after a close belongs to the next entry, not to the closed pass's final value",
          "[realtime][automation][capture]") {
    Rig rig;
    REQUIRE(rig.open(1));
    rig.set(-3'000);
    rig.pump(2);
    (void)rig.drain();
    // All before one callback.
    rig.set(-4'000);
    REQUIRE(rig.close(1));
    REQUIRE(rig.open(2));
    rig.set(-9'000);
    rig.pump(1);
    const std::vector<AutomationRecord> records = rig.drain();
    REQUIRE(records.size() == 3);
    CHECK(records[0].passId == 1);
    CHECK(records[0].value == -4'000.0);
    CHECK(records[1].end);
    CHECK(records[1].passId == 1);
    CHECK(records[2].passId == 2);
    CHECK(records[2].value == -9'000.0);
}

// The graph driver's offline state (m6c-bounce; spec, "Graph ownership", Bounce):
// beginOffline() takes the live graph from the stopped or the running driver (the
// device stops first), renderOfflineBlock() processes it with no rise, no click and
// no SRC, a graph published meanwhile waits and a parameter change waits in the
// inbox, and endOffline() returns to stopped, installing and applying both. The
// expected samples come from the source's formula, never from the driver. The
// binary links siann_rt_alloc_guard: the offline block loop runs marked realtime.

#include <catch2/catch_test_macros.hpp>

#include <cmath>
#include <cstdint>
#include <memory>
#include <span>
#include <vector>

#include "siann/graph/graph.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/host/manual_audio_device.hpp"
#include "siann/realtime/click.hpp"
#include "siann/realtime/graph_driver.hpp"
#include "siann/rt/realtime_thread.hpp"

using namespace siann;
using realtime::DriverState;
using realtime::GraphDriver;

namespace {

constexpr int kBlock = 64;
constexpr std::int64_t kRate = 48'000;

// Sample t of channel c, every value distinct and never zero.
float valueAt(int channel, std::int64_t t) noexcept {
    return static_cast<float>((t % 997) + 1) / 1'000.0f * (channel == 0 ? 1.0f : -1.0f);
}

class RampNode final : public graph::Node {
public:
    explicit RampNode(float scale = 1.0f) : scale_(scale) {}
    int outputChannels() const override { return 2; }
    void process(const graph::ProcessContext& context, std::span<const graph::AudioBufferView>,
                 const graph::AudioBufferView& output) noexcept override {
        for (int c = 0; c < 2; ++c) {
            for (int i = 0; i < context.frames; ++i) {
                output.channel(c)[i] = context.rolling ? valueAt(c, context.blockStart + i) * scale_ : 0.0f;
            }
        }
    }

private:
    float scale_;
};

struct Built {
    std::unique_ptr<graph::PreparedGraph> graph;
    graph::NodeId fader = 0;
};

// ramp -> fader (0 dB, centre): the output is the ramp, exactly.
Built rampGraph(float scale = 1.0f) {
    graph::GraphBuilder b;
    const graph::NodeId source = b.add(std::make_unique<RampNode>(scale), "ramp");
    Built built;
    built.fader = b.add(std::make_unique<graph::TrackFaderNode>(2, 0, 0, false, false), "fader");
    b.connect(source, built.fader);
    b.setOutput(built.fader);
    built.graph = std::move(b).compile(kBlock);
    return built;
}

host::AudioDeviceConfig config() {
    host::AudioDeviceConfig c;
    c.sampleRate = kRate;
    c.bufferFrames = kBlock;
    c.outputChannels = 2;
    return c;
}

// Renders [start, start + blocks * kBlock) offline; checks each sample against the ramp times `scale`.
bool rendersRamp(GraphDriver& driver, std::int64_t start, int blocks, float scale = 1.0f) {
    bool same = true;
    for (int b = 0; b < blocks; ++b) {
        const std::int64_t at = start + static_cast<std::int64_t>(b) * kBlock;
        const host::AudioBufferView& out = driver.renderOfflineBlock(at, kBlock);
        if (out.channelCount != 2 || out.frames < kBlock) {
            return false;
        }
        for (int c = 0; c < 2; ++c) {
            for (int i = 0; i < kBlock; ++i) {
                same = same && out.channel(c)[i] == valueAt(c, at + i) * scale;
            }
        }
    }
    return same;
}

}  // namespace

TEST_CASE("beginOffline from stopped takes the live graph and renders it with no rise", "[driver][offline][bounce]") {
    GraphDriver driver({});
    Built built = rampGraph();
    const graph::PreparedGraph* live = built.graph.get();
    driver.publish(std::move(built.graph));
    REQUIRE(driver.state() == DriverState::stopped);
    CHECK(driver.beginOffline() == live);
    CHECK(driver.state() == DriverState::offline);
    // The first block is the graph's output already: no fade-in.
    CHECK(rendersRamp(driver, 1'000, 4));
    driver.endOffline();
    CHECK(driver.state() == DriverState::stopped);
}

TEST_CASE("beginOffline from realtime stops the device, and an offline block adds no click",
          "[driver][offline][bounce][click]") {
    GraphDriver driver({});
    driver.publish(rampGraph().graph);
    driver.setClickTempo(realtime::ClickTempo::build({time::TempoPoint{time::MusicTime{0}, 120'000}}, kRate));
    driver.setClick(true, 1.0f);  // the metronome is on at full level
    host::ManualAudioDevice device;
    driver.start(device, config());
    driver.play();
    std::vector<std::vector<float>> capture;
    device.pumpAll(4, capture);
    driver.poll();
    REQUIRE(driver.state() == DriverState::realtime);

    REQUIRE(driver.beginOffline() != nullptr);
    CHECK(driver.state() == DriverState::offline);
    CHECK_THROWS(device.pump(1));  // the device stopped: no callback runs
    // From 0, where the click's first beat falls: the output is the graph's alone.
    CHECK(rendersRamp(driver, 0, 8));
    driver.endOffline();
    CHECK(driver.state() == DriverState::stopped);
    // The device can be started again afterwards.
    driver.start(device, config());
    CHECK(driver.state() == DriverState::realtime);
    device.pumpAll(1, capture);
    driver.stop();
}

TEST_CASE("an offline block allocates nothing", "[driver][offline][bounce][alloc]") {
    GraphDriver driver({});
    driver.publish(rampGraph().graph);
    REQUIRE(driver.beginOffline() != nullptr);
    driver.locateOffline(1, 500);
    const auto before = rt::allocationViolations();
    bool same = true;
    {
        const rt::ScopedRealtimeThread realtime;
        same = rendersRamp(driver, 500, 16);
    }
    CHECK(rt::allocationViolations() == before);
    CHECK(same);
    driver.endOffline();
}

TEST_CASE("a graph published while offline waits, and endOffline installs it", "[driver][offline][bounce]") {
    GraphDriver driver({});
    Built first = rampGraph();
    const graph::PreparedGraph* firstGraph = first.graph.get();
    const std::uint64_t firstEpoch = driver.publish(std::move(first.graph));
    REQUIRE(driver.beginOffline() == firstGraph);
    const std::uint64_t secondEpoch = driver.publish(rampGraph(0.5f).graph);
    driver.poll();
    CHECK(driver.liveEpoch() == firstEpoch);
    CHECK(rendersRamp(driver, 0, 2));  // still the first graph
    driver.endOffline();
    CHECK(driver.liveEpoch() == secondEpoch);
    REQUIRE(driver.beginOffline() != nullptr);
    CHECK(rendersRamp(driver, 0, 2, 0.5f));
    driver.endOffline();
}

TEST_CASE("a parameter pushed while offline does not reach the graph and is applied after",
          "[driver][offline][bounce]") {
    GraphDriver driver({});
    Built built = rampGraph();
    const graph::NodeId fader = built.fader;
    const std::uint64_t epoch = driver.publish(std::move(built.graph));
    REQUIRE(driver.beginOffline() != nullptr);
    REQUIRE(driver.pushParam(realtime::ParamChange{epoch, fader, graph::TrackFaderNode::kMute, 1.0, 0}));
    driver.poll();
    CHECK(rendersRamp(driver, 0, 4));  // not muted
    driver.endOffline();
    REQUIRE(driver.beginOffline() != nullptr);
    const host::AudioBufferView& out = driver.renderOfflineBlock(0, kBlock);
    bool silent = true;
    for (int i = 0; i < kBlock; ++i) {
        silent = silent && out.channel(0)[i] == 0.0f && out.channel(1)[i] == 0.0f;
    }
    CHECK(silent);  // the mute arrived once the driver was stopped again
    driver.endOffline();
}

TEST_CASE("beginOffline without a live graph, or while offline, is refused", "[driver][offline][bounce]") {
    GraphDriver empty({});
    CHECK(empty.beginOffline() == nullptr);
    CHECK(empty.state() == DriverState::stopped);
    GraphDriver driver({});
    driver.publish(rampGraph().graph);
    REQUIRE(driver.beginOffline() != nullptr);
    CHECK_THROWS_AS(driver.beginOffline(), std::logic_error);
    host::ManualAudioDevice device;
    CHECK_THROWS_AS(driver.start(device, config()), std::logic_error);
    driver.endOffline();
    driver.endOffline();  // a second end changes nothing
    CHECK(driver.state() == DriverState::stopped);
}

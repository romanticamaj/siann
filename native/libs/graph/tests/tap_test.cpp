// m6c-bounce (spec, "siann-graph and siann-engine", Bounce and stems): a bounce
// reads each stem from its tap, a node of the prepared graph, after process(),
// and shifts it by the latency accumulated at that node. No node is added for a
// tap. The expected values come from NoiseNode::sample, never from the graph.

#include <catch2/catch_test_macros.hpp>

#include <cstdint>
#include <memory>
#include <vector>

#include "pdc_fixtures.hpp"
#include "siann/graph/graph.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/rt/realtime_thread.hpp"

using namespace siann::graph;
using pdc::NoiseNode;

namespace {

constexpr int kBlock = 64;

// noise -> latency(L) -> fader (0 dB, centre) -> master <- noise2 (no latency)
struct TapGraph {
    std::unique_ptr<PreparedGraph> graph;
    NodeId source = 0;
    NodeId fader = 0;
    NodeId plain = 0;
};

TapGraph build(std::int64_t latency) {
    GraphBuilder b;
    TapGraph g;
    const NodeId master = b.add(std::make_unique<BusNode>(2), "master");
    g.source = b.add(std::make_unique<NoiseNode>(2), "noise");
    const NodeId delay = b.add(std::make_unique<FakeLatencyNode>(2, latency), "latency");
    g.fader = b.add(std::make_unique<TrackFaderNode>(2, 0, 0, false, false), "fader");
    g.plain = b.add(std::make_unique<NoiseNode>(2), "plain");
    b.connect(g.source, delay);
    b.connect(delay, g.fader);
    b.connect(g.fader, master);
    b.connect(g.plain, master);
    b.setOutput(master);
    g.graph = std::move(b).compile(kBlock);
    return g;
}

}  // namespace

TEST_CASE("A prepared graph exposes a node's output after process and the latency accumulated at it",
          "[graph][tap]") {
    TapGraph g = build(40);
    CHECK(g.graph->outputLatency(g.fader) == 40);
    CHECK(g.graph->outputLatency(g.plain) == 0);
    CHECK(g.graph->totalLatency() == 40);
    g.graph->process(ProcessContext{0, kBlock});
    const AudioBufferView& source = g.graph->nodeOutput(g.source);
    REQUIRE(source.channelCount == 2);
    REQUIRE(source.frames >= kBlock);
    for (int i = 0; i < kBlock; ++i) {
        CHECK(source.channel(0)[i] == NoiseNode::sample(0, i));
        CHECK(source.channel(1)[i] == NoiseNode::sample(1, i));
    }
    // An unknown slot gives an empty view, never another node's buffer.
    CHECK(g.graph->nodeOutput(9'999).channelCount == 0);
}

TEST_CASE("A tap behind a latent node, shifted by its latency, is the undelayed signal sample for sample",
          "[graph][tap]") {
    constexpr std::int64_t kLatency = 100;
    TapGraph g = build(kLatency);
    const std::int64_t shift = g.graph->outputLatency(g.fader);
    REQUIRE(shift == kLatency);
    constexpr std::int64_t kFrames = 640;
    std::vector<float> tapped[2];
    tapped[0].reserve(static_cast<std::size_t>(kFrames));
    tapped[1].reserve(static_cast<std::size_t>(kFrames));
    const auto violations = siann::rt::allocationViolations();
    {
        const siann::rt::ScopedRealtimeThread realtime;  // reading a tap allocates nothing
        for (std::int64_t done = 0; done < kFrames + shift; done += kBlock) {
            g.graph->process(ProcessContext{done, kBlock});
            const AudioBufferView& view = g.graph->nodeOutput(g.fader);
            for (int i = 0; i < kBlock; ++i) {
                const std::int64_t index = done + i - shift;
                if (index >= 0 && index < kFrames) {
                    for (int c = 0; c < 2; ++c) {
                        tapped[c].push_back(view.channel(c)[i]);
                    }
                }
            }
        }
    }
    CHECK(siann::rt::allocationViolations() == violations);
    REQUIRE(tapped[0].size() == static_cast<std::size_t>(kFrames));
    for (std::int64_t i = 0; i < kFrames; ++i) {
        // A centred fader at 0 dB passes a stereo input through exactly.
        CHECK(tapped[0][static_cast<std::size_t>(i)] == NoiseNode::sample(0, i));
        CHECK(tapped[1][static_cast<std::size_t>(i)] == NoiseNode::sample(1, i));
    }
}

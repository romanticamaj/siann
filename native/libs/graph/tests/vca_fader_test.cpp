// m6c-groups-vca (architecture spec, "Channels and I/O", M6c derived gain): a
// member's fader hears its own gain, clamped to the entity's range, plus its
// VCA's gain in dB outside that clamp; a VCA at minus infinity, or a muted VCA,
// silences it whatever its own mute says. The VCA parameters work the same
// over a reading gain lane and under the write-pass overrides, and setting them
// does not allocate on the audio thread. Expected values are computed here in
// double from the spec's closed form, never from the code under test.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <climits>
#include <cmath>
#include <cstdint>
#include <limits>
#include <memory>
#include <vector>

#include "siann/graph/automation.hpp"
#include "siann/graph/graph.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/rt/realtime_thread.hpp"

using namespace siann::graph;

namespace {

constexpr double kLsb24 = 1.0 / 8'388'608.0;

class ConstNode final : public Node {
public:
    ConstNode(int channels, float value) : channels_(channels), value_(value) {}
    int outputChannels() const override { return channels_; }
    void process(const ProcessContext& context, std::span<const AudioBufferView>,
                 const AudioBufferView& output) noexcept override {
        for (int c = 0; c < channels_; ++c) {
            for (int i = 0; i < context.frames; ++i) {
                output.channel(c)[i] = value_;
            }
        }
    }

private:
    int channels_;
    float value_;
};

struct Rendered {
    std::vector<float> left;
    std::vector<float> right;
};

Rendered render(PreparedGraph& graph, std::int64_t from, std::int64_t frames, int block = 64) {
    Rendered out;
    for (std::int64_t start = from; start < from + frames; start += block) {
        const int n = static_cast<int>(std::min<std::int64_t>(block, from + frames - start));
        graph.process(ProcessContext{start, n});
        for (int i = 0; i < n; ++i) {
            out.left.push_back(graph.output().channel(0)[i]);
            out.right.push_back(graph.output().channel(1)[i]);
        }
    }
    return out;
}

std::unique_ptr<PreparedGraph> strip(std::unique_ptr<Node> node, int channels = 2) {
    GraphBuilder b;
    const NodeId source = b.add(std::make_unique<ConstNode>(channels, 1.0f), "source");
    const NodeId target = b.add(std::move(node), "node");
    b.connect(source, target);
    b.setOutput(target);
    return std::move(b).compile(64);
}

double fromMilliDb(double milliDb) {
    return std::pow(10.0, milliDb / 20'000.0);
}

bool within(float actual, double expected, double tolerance = kLsb24) {
    return std::abs(static_cast<double>(actual) - expected) <= tolerance * std::max(1.0, std::abs(expected));
}

bool silent(const Rendered& out) {
    return std::all_of(out.left.begin(), out.left.end(), [](float s) { return s == 0.0f; }) &&
           std::all_of(out.right.begin(), out.right.end(), [](float s) { return s == 0.0f; });
}

bool every(const std::vector<float>& samples, double expected) {
    return std::all_of(samples.begin(), samples.end(), [expected](float s) { return within(s, expected); });
}

}  // namespace

TEST_CASE("A VCA's gain adds to the fader's clamped own gain, outside the clamp", "[nodes][vca]") {
    auto node = std::make_unique<TrackFaderNode>(2, -3'000, 0, false);
    TrackFaderNode* raw = node.get();
    auto graph = strip(std::move(node));
    CHECK(every(render(*graph, 0, 64).left, fromMilliDb(-3'000)));

    raw->setParameter(TrackFaderNode::kVcaGainMilliDb, -6'000, 0);
    const Rendered lowered = render(*graph, 64, 64);
    CHECK(every(lowered.left, fromMilliDb(-9'000)));
    CHECK(every(lowered.right, fromMilliDb(-9'000)));
    double value = 0.0;
    REQUIRE(raw->parameterValue(TrackFaderNode::kVcaGainMilliDb, value));
    CHECK(value == -6'000.0);
    // The own gain is untouched by the VCA.
    REQUIRE(raw->parameterValue(TrackFaderNode::kGainMilliDb, value));
    CHECK(value == -3'000.0);

    // The own gain is clamped to +24 dB; the VCA's +6 dB is heard above it.
    raw->setParameter(TrackFaderNode::kGainMilliDb, 30'000, 0);
    raw->setParameter(TrackFaderNode::kVcaGainMilliDb, 6'000, 0);
    CHECK(every(render(*graph, 128, 64).left, fromMilliDb(30'000)));

    // A VCA at minus infinity silences; back at 0 dB the own gain is heard.
    raw->setParameter(TrackFaderNode::kVcaGainMilliDb, INT32_MIN, 0);
    CHECK(silent(render(*graph, 192, 64)));
    raw->setParameter(TrackFaderNode::kVcaGainMilliDb, -3e9, 0);
    CHECK(silent(render(*graph, 256, 64)));
    raw->setParameter(TrackFaderNode::kVcaGainMilliDb, 0, 0);
    CHECK(every(render(*graph, 320, 64).left, fromMilliDb(24'000)));
    // A NaN changes nothing; the VCA's own range is the gain range.
    raw->setParameter(TrackFaderNode::kVcaGainMilliDb, std::numeric_limits<double>::quiet_NaN(), 0);
    CHECK(every(render(*graph, 384, 64).left, fromMilliDb(24'000)));
    raw->setParameter(TrackFaderNode::kGainMilliDb, 0, 0);
    raw->setParameter(TrackFaderNode::kVcaGainMilliDb, 1e9, 0);
    CHECK(every(render(*graph, 448, 64).left, fromMilliDb(24'000)));
    // An own gain at minus infinity stays silent whatever the VCA.
    raw->setParameter(TrackFaderNode::kGainMilliDb, INT32_MIN, 0);
    CHECK(silent(render(*graph, 512, 64)));
}

TEST_CASE("A muted VCA silences the fader independently of its own mute", "[nodes][vca]") {
    auto node = std::make_unique<TrackFaderNode>(2, 0, 0, false);
    TrackFaderNode* raw = node.get();
    auto graph = strip(std::move(node));
    raw->setParameter(TrackFaderNode::kVcaMute, 1.0, 0);
    CHECK(silent(render(*graph, 0, 64)));
    double value = 0.0;
    REQUIRE(raw->parameterValue(TrackFaderNode::kVcaMute, value));
    CHECK(value == 1.0);
    // The own mute cannot lift it.
    raw->setParameter(TrackFaderNode::kMute, 1.0, 0);
    raw->setParameter(TrackFaderNode::kMute, 0.0, 0);
    CHECK(silent(render(*graph, 64, 64)));
    raw->setParameter(TrackFaderNode::kVcaMute, 0.0, 0);
    CHECK(every(render(*graph, 128, 64).left, 1.0));
    // Nor does the VCA lift the own mute.
    raw->setParameter(TrackFaderNode::kMute, 1.0, 0);
    raw->setParameter(TrackFaderNode::kVcaMute, 0.0, 0);
    CHECK(silent(render(*graph, 192, 64)));
}

TEST_CASE("The constructor takes the VCA's gain and mute", "[nodes][vca]") {
    const TrackFaderNode lowered(2, -3'000, 0, false, false, {}, -6'000, false);
    CHECK(within(lowered.leftGain(), fromMilliDb(-9'000)));
    CHECK(within(lowered.rightGain(), fromMilliDb(-9'000)));
    const TrackFaderNode muted(2, 0, 0, false, false, {}, 0, true);
    CHECK(muted.leftGain() == 0.0f);
    const TrackFaderNode down(2, 0, 0, false, false, {}, INT32_MIN, false);
    CHECK(down.leftGain() == 0.0f);
    // A mono member keeps its pan law under the VCA.
    const TrackFaderNode mono(1, 0, 0, false, false, {}, -6'000, false);
    CHECK(within(mono.leftGain(), std::sqrt(0.5) * fromMilliDb(-6'000), 1e-6));
}

TEST_CASE("The VCA's gain adds to a reading gain lane per sample, and to the write-pass overrides",
          "[nodes][vca][automation]") {
    const std::vector<AutomationPoint> points{{0, -12'000}, {256, 20'000}};
    auto node = std::make_unique<TrackFaderNode>(2, 0, 0, false, false,
                                                 FaderLanes{AutomationCurve(points, AutomationDomain::gain), {}});
    TrackFaderNode* raw = node.get();
    auto graph = strip(std::move(node));
    raw->setParameter(TrackFaderNode::kVcaGainMilliDb, -6'000, 0);
    const Rendered lane = render(*graph, 0, 256);
    for (std::int64_t t = 0; t < 256; ++t) {
        const double laneValue = -12'000.0 + 32'000.0 * static_cast<double>(t) / 256.0;
        INFO(t);
        CHECK(within(lane.left[static_cast<std::size_t>(t)], fromMilliDb(laneValue - 6'000.0), 1e-5));
    }
    // Trim: the lane plus the difference is clamped, then the VCA is added.
    raw->setParameter(TrackFaderNode::kGainOverride, TrackFaderNode::kOverrideTrim, 0);
    raw->setParameter(TrackFaderNode::kGainMilliDb, 10'000, 0);
    raw->setParameter(TrackFaderNode::kVcaGainMilliDb, 3'000, 0);
    const Rendered trimmed = render(*graph, 256, 64);
    // Past the last point the lane holds at +20 dB: +30 dB clamps to +24, then +3.
    CHECK(every(trimmed.left, fromMilliDb(27'000)));
    // Absolute: the parameter's value in place of the lane's, then the VCA.
    raw->setParameter(TrackFaderNode::kGainOverride, TrackFaderNode::kOverrideAbsolute, 0);
    raw->setParameter(TrackFaderNode::kGainMilliDb, -20'000, 0);
    CHECK(every(render(*graph, 320, 64).left, fromMilliDb(-17'000)));
    // A muted or minus-infinity VCA silences a reading lane too.
    raw->setParameter(TrackFaderNode::kGainOverride, TrackFaderNode::kOverrideOff, 0);
    raw->setParameter(TrackFaderNode::kVcaMute, 1.0, 0);
    CHECK(silent(render(*graph, 384, 64)));
    raw->setParameter(TrackFaderNode::kVcaMute, 0.0, 0);
    raw->setParameter(TrackFaderNode::kVcaGainMilliDb, INT32_MIN, 0);
    CHECK(silent(render(*graph, 448, 64)));
}

TEST_CASE("Setting a VCA parameter and processing do not allocate on the audio thread", "[nodes][vca][realtime]") {
    auto node = std::make_unique<TrackFaderNode>(2, -3'000, 0, false);
    TrackFaderNode* raw = node.get();
    auto graph = strip(std::move(node));
    (void)render(*graph, 0, 64);
    const auto violations = siann::rt::allocationViolations();
    {
        siann::rt::ScopedRealtimeThread realtime;
        raw->setParameter(TrackFaderNode::kVcaGainMilliDb, -6'000, 256);
        raw->setParameter(TrackFaderNode::kVcaMute, 1.0, 256);
        raw->setParameter(TrackFaderNode::kVcaMute, 0.0, 256);
        for (std::int64_t start = 64; start < 64 + 512; start += 64) {
            graph->process(ProcessContext{start, 64});
        }
    }
    CHECK(siann::rt::allocationViolations() == violations);
    // After the ramp the derived gain is heard.
    CHECK(every(render(*graph, 576, 64).left, fromMilliDb(-9'000)));
}

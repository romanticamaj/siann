// m6a-lanes (architecture spec, "Automation", Lanes and evaluation, and
// "Latency model"): lanes compile to segments evaluated per sample from the
// frame alone, in the fader and the send node both graphs share. Expected
// values come from the closed form in the spec, computed here in double, never
// from the code under test.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <climits>
#include <cmath>
#include <cstdint>
#include <memory>
#include <numbers>
#include <tuple>
#include <vector>

#include "siann/graph/automation.hpp"
#include "siann/graph/graph.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/rt/realtime_thread.hpp"

using namespace siann::graph;

namespace {

// 24-bit full scale: one least significant bit.
constexpr double kLsb24 = 1.0 / 8'388'608.0;

// Outputs `value` on every channel of every frame.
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

// Renders `frames` frames from `from` in blocks of `block`.
Rendered render(PreparedGraph& graph, std::int64_t from, std::int64_t frames, int block) {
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

// A constant source of `channels` into `node`, the output.
std::unique_ptr<PreparedGraph> strip(int channels, std::unique_ptr<Node> node, int maxBlock, float value = 1.0f) {
    GraphBuilder b;
    const NodeId source = b.add(std::make_unique<ConstNode>(channels, value), "source");
    const NodeId target = b.add(std::move(node), "node");
    b.connect(source, target);
    b.setOutput(target);
    return std::move(b).compile(maxBlock);
}

AutomationCurve gainCurve(std::vector<AutomationPoint> points) {
    return AutomationCurve(points, AutomationDomain::gain);
}

AutomationCurve panCurve(std::vector<AutomationPoint> points) {
    return AutomationCurve(points, AutomationDomain::linear);
}

std::unique_ptr<TrackFaderNode> fader(int channels, std::vector<AutomationPoint> gain,
                                      std::vector<AutomationPoint> pan = {}, std::int32_t staticGain = 0,
                                      std::int32_t staticPan = 0, bool mute = false, bool solo = false) {
    return std::make_unique<TrackFaderNode>(channels, staticGain, staticPan, mute, solo,
                                            FaderLanes{gainCurve(std::move(gain)), panCurve(std::move(pan))});
}

// The spec's closed form: the value at frame t of a lane, holding before the
// first point and after the last.
double laneValue(const std::vector<AutomationPoint>& points, std::int64_t t) {
    if (t <= points.front().position) {
        return points.front().value;
    }
    for (std::size_t k = 1; k < points.size(); ++k) {
        const auto& a = points[k - 1];
        const auto& b = points[k];
        if (t <= b.position) {
            return a.value + (static_cast<double>(b.value) - a.value) * static_cast<double>(t - a.position) /
                                 static_cast<double>(b.position - a.position);
        }
    }
    return points.back().value;
}

// 10^(mdB / 20000) of the closed form, for a lane without minus infinity.
double gainAt(const std::vector<AutomationPoint>& points, std::int64_t t) {
    return std::pow(10.0, laneValue(points, t) / 20'000.0);
}

bool within(float actual, double expected, double tolerance = kLsb24) {
    return std::abs(static_cast<double>(actual) - expected) <= tolerance;
}

}  // namespace

TEST_CASE("compileSegments gives one segment per pair of consecutive points; one point is a constant",
          "[graph][automation]") {
    const std::vector<AutomationPoint> pan{{0, -10'000}, {100, 2'500}, {300, 10'000}};
    const auto segments = compileSegments(pan, AutomationDomain::linear);
    REQUIRE(segments.size() == 2);
    CHECK(segments[0].start == 0);
    CHECK(segments[0].end == 100);
    CHECK(segments[0].from == -10'000.0);
    CHECK(segments[0].to == 2'500.0);
    CHECK_FALSE(segments[0].amplitude);
    CHECK(segments[1].start == 100);
    CHECK(segments[1].end == 300);
    CHECK(segments[1].from == 2'500.0);
    CHECK(segments[1].to == 10'000.0);

    // A gain segment with an end at minus infinity is in amplitude.
    const std::vector<AutomationPoint> gain{{0, 0}, {100, -6'000}, {300, INT32_MIN}};
    const auto gainSegments = compileSegments(gain, AutomationDomain::gain);
    REQUIRE(gainSegments.size() == 2);
    CHECK_FALSE(gainSegments[0].amplitude);
    CHECK(gainSegments[0].from == 0.0);
    CHECK(gainSegments[0].to == -6'000.0);
    CHECK(gainSegments[1].amplitude);
    CHECK(gainSegments[1].from == std::pow(10.0, -6'000.0 / 20'000.0));
    CHECK(gainSegments[1].to == 0.0);

    const std::vector<AutomationPoint> one{{50, -3'000}};
    const auto constant = compileSegments(one, AutomationDomain::gain);
    REQUIRE(constant.size() == 1);
    CHECK(constant[0].start == 50);
    CHECK(constant[0].end == 50);
    CHECK(constant[0].from == -3'000.0);
    CHECK(constant[0].to == -3'000.0);
    CHECK(compileSegments(std::vector<AutomationPoint>{}, AutomationDomain::gain).empty());

    // valueAt from the frame alone, holding outside the points.
    const AutomationCurve curve(pan, AutomationDomain::linear);
    CHECK(curve.valueAt(-5) == -10'000.0);
    CHECK(curve.valueAt(0) == -10'000.0);
    CHECK(curve.valueAt(1) == laneValue(pan, 1));
    CHECK(curve.valueAt(100) == 2'500.0);
    CHECK(curve.valueAt(299) == laneValue(pan, 299));
    CHECK(curve.valueAt(300) == 10'000.0);
    CHECK(curve.valueAt(1'000'000) == 10'000.0);
    CHECK(AutomationCurve(one, AutomationDomain::gain).valueAt(0) == std::pow(10.0, -3'000.0 / 20'000.0));
    CHECK(AutomationCurve().empty());
}

TEST_CASE("A gain lane is sample-accurate: every sample is 10^(v(t)/20000) and a point pair moves within a block",
          "[graph][automation]") {
    // Points mid-block: 100 and 101 inside the first 512 block, then a long ramp.
    const std::vector<AutomationPoint> points{{100, 0}, {101, -6'000}, {700, -600}, {3'000, -24'000}};
    auto graph = strip(2, fader(2, points), 512);
    const Rendered out = render(*graph, 0, 4'096, 512);
    std::size_t misses = 0;
    for (std::int64_t t = 0; t < 4'096; ++t) {
        const double expected = gainAt(points, t);
        const auto i = static_cast<std::size_t>(t);
        if (!within(out.left[i], expected) || !within(out.right[i], expected)) {
            ++misses;
        }
    }
    CHECK(misses == 0);
    // Sample 100 is still v0, sample 101 already v1, and the ramp's first change
    // is at p0 + 1 and its last at p1.
    CHECK(out.left[100] == 1.0f);
    CHECK(within(out.left[101], std::pow(10.0, -6'000.0 / 20'000.0)));
    CHECK(out.left[99] == 1.0f);
    CHECK(out.left[102] != out.left[101]);
    CHECK(within(out.left[3'000], std::pow(10.0, -24'000.0 / 20'000.0)));
    CHECK(out.left[3'000] == out.left[3'001]);
    CHECK(out.left[2'999] != out.left[3'000]);
}

TEST_CASE("Lane output does not depend on the block size or on where the render starts", "[graph][automation]") {
    const std::vector<AutomationPoint> gain{{37, -1'000}, {1'000, -20'000}, {1'001, 3'000}, {6'000, INT32_MIN}};
    const std::vector<AutomationPoint> pan{{0, -10'000}, {2'500, 7'000}, {9'000, -2'000}};
    const auto reference = [&] {
        auto graph = strip(1, fader(1, gain, pan), 4'096, 0.75f);
        return render(*graph, 0, 10'000, 4'096);
    }();
    for (const int block : {1, 64, 512}) {
        INFO("block " << block);
        auto graph = strip(1, fader(1, gain, pan), block, 0.75f);
        const Rendered out = render(*graph, 0, 10'000, block);
        CHECK(out.left == reference.left);
        CHECK(out.right == reference.right);
    }
    // A start in the middle of a segment (a locate) gives the same samples.
    for (const std::int64_t start : {std::int64_t{500}, std::int64_t{1'001}, std::int64_t{4'321}}) {
        INFO("start " << start);
        auto graph = strip(1, fader(1, gain, pan), 64, 0.75f);
        const Rendered out = render(*graph, start, 10'000 - start, 64);
        CHECK(out.left == std::vector<float>(reference.left.begin() + start, reference.left.end()));
        CHECK(out.right == std::vector<float>(reference.right.begin() + start, reference.right.end()));
    }
}

TEST_CASE("A pan lane is linear in pan units through the fader's pan law, mono and stereo", "[graph][automation]") {
    const std::vector<AutomationPoint> pan{{10, -10'000}, {1'010, 10'000}};
    constexpr std::int32_t kStaticGain = -3'000;
    const double gain = std::pow(10.0, kStaticGain / 20'000.0);
    {
        auto graph = strip(1, fader(1, {}, pan, kStaticGain), 256);
        const Rendered out = render(*graph, 0, 1'200, 256);
        std::size_t misses = 0;
        for (std::int64_t t = 0; t < 1'200; ++t) {
            const double p = std::clamp(laneValue(pan, t) / 10'000.0, -1.0, 1.0);
            const double theta = (p + 1.0) * std::numbers::pi / 4.0;
            const auto i = static_cast<std::size_t>(t);
            if (!within(out.left[i], gain * std::cos(theta), 1e-6) || !within(out.right[i], gain * std::sin(theta), 1e-6)) {
                ++misses;
            }
        }
        CHECK(misses == 0);
        CHECK(out.right[10] == 0.0f);  // hard left until p0
    }
    {
        auto graph = strip(2, fader(2, {}, pan, kStaticGain), 256);
        const Rendered out = render(*graph, 0, 1'200, 256);
        std::size_t misses = 0;
        for (std::int64_t t = 0; t < 1'200; ++t) {
            const double p = std::clamp(laneValue(pan, t) / 10'000.0, -1.0, 1.0);
            const auto i = static_cast<std::size_t>(t);
            if (!within(out.left[i], gain * std::min(1.0, 1.0 - p), 1e-6) ||
                !within(out.right[i], gain * std::min(1.0, 1.0 + p), 1e-6)) {
                ++misses;
            }
        }
        CHECK(misses == 0);
        CHECK(out.left[1'010] == 0.0f);  // hard right from p1
    }
}

TEST_CASE("A gain segment with an end at minus infinity is linear in amplitude and exactly 0 at that end",
          "[graph][automation]") {
    const std::vector<AutomationPoint> points{{0, -6'000}, {1'000, INT32_MIN}, {2'000, -6'000}};
    auto graph = strip(2, fader(2, points), 128);
    const Rendered out = render(*graph, 0, 2'500, 128);
    const double a0 = std::pow(10.0, -6'000.0 / 20'000.0);
    std::size_t misses = 0;
    for (std::int64_t t = 0; t < 2'500; ++t) {
        double expected = a0;
        if (t > 0 && t <= 1'000) {
            expected = a0 + (0.0 - a0) * static_cast<double>(t) / 1'000.0;
        } else if (t > 1'000 && t <= 2'000) {
            expected = 0.0 + (a0 - 0.0) * static_cast<double>(t - 1'000) / 1'000.0;
        }
        if (!within(out.left[static_cast<std::size_t>(t)], expected)) {
            ++misses;
        }
    }
    CHECK(misses == 0);
    CHECK(out.left[1'000] == 0.0f);
    CHECK(out.right[1'000] == 0.0f);
    CHECK(out.left[999] > 0.0f);
    CHECK(out.left[1'001] > 0.0f);
}

TEST_CASE("Before the first point and after the last a lane holds its value", "[graph][automation]") {
    const std::vector<AutomationPoint> points{{1'000, -6'000}, {2'000, -12'000}};
    auto graph = strip(2, fader(2, points, {}, -40'000), 512);
    const Rendered out = render(*graph, 0, 3'000, 512);
    for (std::int64_t t : {0, 500, 999, 1'000}) {
        INFO(t);
        CHECK(out.left[static_cast<std::size_t>(t)] == gainFromMilliDb(-6'000));
    }
    for (std::int64_t t : {2'000, 2'001, 2'999}) {
        INFO(t);
        CHECK(out.left[static_cast<std::size_t>(t)] == gainFromMilliDb(-12'000));
    }
}

TEST_CASE("read false or no points gives the static value bit for bit, ramps included", "[graph][automation]") {
    for (const int channels : {1, 2}) {
        INFO(channels);
        auto plain = std::make_unique<TrackFaderNode>(channels, -3'000, 2'500, false);
        auto empty = std::make_unique<TrackFaderNode>(channels, -3'000, 2'500, false, false, FaderLanes{});
        auto emptyCurves = std::make_unique<TrackFaderNode>(
            channels, -3'000, 2'500, false, false, FaderLanes{gainCurve({}), panCurve({})});
        TrackFaderNode* a = plain.get();
        TrackFaderNode* b = empty.get();
        TrackFaderNode* c = emptyCurves.get();
        auto ga = strip(channels, std::move(plain), 64, 0.3f);
        auto gb = strip(channels, std::move(empty), 64, 0.3f);
        auto gc = strip(channels, std::move(emptyCurves), 64, 0.3f);
        for (TrackFaderNode* node : {a, b, c}) {
            node->setParameter(TrackFaderNode::kGainMilliDb, -9'000, 100);
            node->setParameter(TrackFaderNode::kPan, -4'000, 37);
        }
        const Rendered ra = render(*ga, 0, 640, 64);
        const Rendered rb = render(*gb, 0, 640, 64);
        const Rendered rc = render(*gc, 0, 640, 64);
        CHECK(ra.left == rb.left);
        CHECK(ra.right == rb.right);
        CHECK(ra.left == rc.left);
        CHECK(ra.right == rc.right);
    }
    SendNode plainSend(2, -6'000, true, false);
    SendNode emptySend(2, -6'000, true, false, false, AutomationCurve{});
    CHECK(plainSend.gain() == emptySend.gain());
}

TEST_CASE("Mute and solo silence still silence a fader whose lanes read", "[graph][automation]") {
    const std::vector<AutomationPoint> gain{{0, 0}, {500, -6'000}};
    const std::vector<AutomationPoint> pan{{0, -5'000}, {500, 5'000}};
    const auto silent = [](const Rendered& r) {
        return std::all_of(r.left.begin(), r.left.end(), [](float s) { return s == 0.0f; }) &&
               std::all_of(r.right.begin(), r.right.end(), [](float s) { return s == 0.0f; });
    };
    {
        auto graph = strip(2, fader(2, gain, pan, 0, 0, true, false), 64);
        CHECK(silent(render(*graph, 0, 600, 64)));
    }
    {
        auto graph = strip(2, fader(2, gain, pan, 0, 0, false, true), 64);
        CHECK(silent(render(*graph, 0, 600, 64)));
    }
    {
        auto node = fader(2, gain, pan, 0, 0, false, true);
        TrackFaderNode* raw = node.get();
        auto graph = strip(2, std::move(node), 64);
        raw->setParameter(TrackFaderNode::kMute, 0.0, 0);  // solo silence is not the mute
        CHECK(silent(render(*graph, 0, 600, 64)));
    }
    {
        auto node = fader(2, gain, pan);
        TrackFaderNode* raw = node.get();
        auto graph = strip(2, std::move(node), 64);
        CHECK_FALSE(silent(render(*graph, 0, 128, 64)));
        raw->setParameter(TrackFaderNode::kMute, 1.0, 0);
        CHECK(silent(render(*graph, 128, 256, 64)));
    }
    // A send under a reading lane: disabled, source muted, solo-silenced.
    for (const auto& [enabled, sourceMute, solo] :
         std::vector<std::tuple<bool, bool, bool>>{{false, false, false}, {true, true, false}, {true, false, true}}) {
        auto graph = strip(2, std::make_unique<SendNode>(2, 0, enabled, sourceMute, solo, gainCurve(gain)), 64);
        CHECK(silent(render(*graph, 0, 600, 64)));
    }
}

TEST_CASE("A send level lane is sample-accurate like a fader gain lane", "[graph][automation][send]") {
    const std::vector<AutomationPoint> points{{100, -144'000}, {101, 0}, {2'000, -12'000}};
    for (const int channels : {1, 2}) {
        INFO(channels);
        auto graph = strip(channels, std::make_unique<SendNode>(channels, -40'000, true, false, false, gainCurve(points)),
                           512);
        const Rendered out = render(*graph, 0, 2'500, 512);
        std::size_t misses = 0;
        for (std::int64_t t = 0; t < 2'500; ++t) {
            const double expected = gainAt(points, t);
            const auto i = static_cast<std::size_t>(t);
            if (!within(out.left[i], expected) || !within(out.right[i], expected)) {
                ++misses;
            }
        }
        CHECK(misses == 0);
        CHECK(out.left[101] == 1.0f);
        CHECK(within(out.left[100], std::pow(10.0, -144'000.0 / 20'000.0)));
    }
}

TEST_CASE("A node behind latency evaluates its lane at the timeline position of the audio it processes",
          "[graph][automation][pdc]") {
    // The source's sample n reaches the fader at frame n + 64: the point at 100
    // lands on output frame 164, before the render shift.
    const std::vector<AutomationPoint> points{{100, 0}, {101, -6'000}};
    GraphBuilder b;
    const NodeId source = b.add(std::make_unique<ConstNode>(2, 1.0f), "source");
    const NodeId latency = b.add(std::make_unique<FakeLatencyNode>(2, 64), "latency");
    const NodeId gainNode = b.add(fader(2, points), "fader");
    b.connect(source, latency);
    b.connect(latency, gainNode);
    b.setOutput(gainNode);
    auto graph = std::move(b).compile(128);
    CHECK(graph->totalLatency() == 64);
    const Rendered out = render(*graph, 0, 512, 128);
    CHECK(out.left[63] == 0.0f);  // the delay line's silence
    CHECK(out.left[64] == 1.0f);
    CHECK(out.left[164] == 1.0f);  // timeline 100: v0
    CHECK(within(out.left[165], std::pow(10.0, -6'000.0 / 20'000.0)));  // timeline 101: v1
    CHECK(out.left[165] == out.left[400]);

    // The same holds after a recompile (the arrival latency is recomputed).
    auto again = graph->recompile();
    const Rendered after = render(*again, 512, 256, 128);
    CHECK(after.left.front() == out.left[400]);
}

TEST_CASE("While a gain lane reads, setParameter on the gain is not heard; pan without a lane still is",
          "[graph][automation]") {
    const std::vector<AutomationPoint> points{{0, -1'000}, {1'000, -9'000}};
    auto reference = strip(2, fader(2, points), 64);
    const Rendered expected = render(*reference, 0, 1'024, 64);

    auto node = fader(2, points);
    TrackFaderNode* raw = node.get();
    auto graph = strip(2, std::move(node), 64);
    Rendered out = render(*graph, 0, 256, 64);
    raw->setParameter(TrackFaderNode::kGainMilliDb, -40'000, 0);
    raw->setParameter(TrackFaderNode::kGainMilliDb, 6'000, 32);
    const Rendered rest = render(*graph, 256, 512, 64);
    out.left.insert(out.left.end(), rest.left.begin(), rest.left.end());
    out.right.insert(out.right.end(), rest.right.begin(), rest.right.end());
    CHECK(out.left == std::vector<float>(expected.left.begin(), expected.left.begin() + 768));
    CHECK(out.right == std::vector<float>(expected.right.begin(), expected.right.begin() + 768));

    // Pan has no lane here: a hard right silences the left side of a stereo input.
    raw->setParameter(TrackFaderNode::kPan, 10'000, 0);
    const Rendered panned = render(*graph, 768, 256, 64);
    CHECK(std::all_of(panned.left.begin(), panned.left.end(), [](float s) { return s == 0.0f; }));
    CHECK(panned.right == std::vector<float>(expected.right.begin() + 768, expected.right.end()));

    // A send's level lane likewise outranks its level parameter.
    const std::vector<AutomationPoint> level{{0, -3'000}, {500, -6'000}};
    auto sendReference = strip(2, std::make_unique<SendNode>(2, 0, true, false, false, gainCurve(level)), 64);
    const Rendered sendExpected = render(*sendReference, 0, 640, 64);
    auto send = std::make_unique<SendNode>(2, 0, true, false, false, gainCurve(level));
    SendNode* rawSend = send.get();
    auto sendGraph = strip(2, std::move(send), 64);
    rawSend->setParameter(SendNode::kLevelMilliDb, -60'000, 0);
    CHECK(render(*sendGraph, 0, 640, 64).left == sendExpected.left);
}

// m6a-write-passes (spec, "Automation", Write modes, item 5): while a pass is
// open its value is heard in place of the lane's, as an absolute value or, under
// Trim, as the lane's value plus a difference in the target's unit, clamped.

TEST_CASE("An absolute pass override is heard over a reading gain lane and released back to it",
          "[graph][automation][override]") {
    const std::vector<AutomationPoint> points{{0, -6'000}, {1'000, -6'000}};
    auto node = fader(2, points);
    TrackFaderNode* raw = node.get();
    auto graph = strip(2, std::move(node), 64);
    raw->setParameter(TrackFaderNode::kGainMilliDb, -12'000, 0);
    const Rendered lane = render(*graph, 0, 64, 64);
    CHECK(within(lane.left[10], gainAt(points, 10)));
    raw->setParameter(TrackFaderNode::kGainOverride, TrackFaderNode::kOverrideAbsolute, 0);
    const Rendered held = render(*graph, 64, 64, 64);
    for (const float s : held.left) {
        CHECK(within(s, std::pow(10.0, -12'000 / 20'000.0)));
    }
    double value = 0.0;
    REQUIRE(graph->parameterValue(1, TrackFaderNode::kGainMilliDb, value));
    CHECK(value == -12'000.0);
    raw->setParameter(TrackFaderNode::kGainOverride, TrackFaderNode::kOverrideOff, 0);
    const Rendered released = render(*graph, 128, 64, 64);
    CHECK(within(released.left[0], gainAt(points, 128)));
}

TEST_CASE("A trim override adds the difference to the lane per sample, clamped, and minus infinity silences",
          "[graph][automation][override]") {
    const std::vector<AutomationPoint> points{{0, -12'000}, {256, 20'000}};
    auto node = fader(2, points, {{0, 9'000}});
    TrackFaderNode* raw = node.get();
    auto graph = strip(2, std::move(node), 64);
    raw->setParameter(TrackFaderNode::kGainOverride, TrackFaderNode::kOverrideTrim, 0);
    raw->setParameter(TrackFaderNode::kGainMilliDb, 3'000, 0);
    raw->setParameter(TrackFaderNode::kPanOverride, TrackFaderNode::kOverrideTrim, 0);
    raw->setParameter(TrackFaderNode::kPan, 2'000, 0);
    const Rendered out = render(*graph, 0, 256, 64);
    for (std::int64_t t = 0; t < 256; ++t) {
        const double milliDb = std::min(laneValue(points, t) + 3'000.0, 24'000.0);
        // Pan 9000 + 2000 clamps to hard right: the left side of a stereo input is 0.
        CHECK(out.left[static_cast<std::size_t>(t)] == 0.0f);
        CHECK(within(out.right[static_cast<std::size_t>(t)], std::pow(10.0, milliDb / 20'000.0), 1e-5));
    }
    raw->setParameter(TrackFaderNode::kGainMilliDb, INT32_MIN, 0);
    const Rendered silent = render(*graph, 256, 64, 64);
    CHECK(std::all_of(silent.right.begin(), silent.right.end(), [](float s) { return s == 0.0f; }));
}

TEST_CASE("A send's level override is heard over its lane", "[graph][automation][override][send]") {
    auto send = std::make_unique<SendNode>(2, 0, true, false, false, gainCurve({{0, -3'000}, {500, -6'000}}));
    SendNode* raw = send.get();
    auto graph = strip(2, std::move(send), 64);
    raw->setParameter(SendNode::kLevelMilliDb, -20'000, 0);
    raw->setParameter(SendNode::kLevelOverride, SendNode::kOverrideAbsolute, 0);
    const Rendered out = render(*graph, 0, 128, 64);
    for (const float s : out.left) {
        CHECK(within(s, 0.1));
    }
}

TEST_CASE("swapLanes changes a live node's curves without allocating and hands the old ones back",
          "[graph][automation][override]") {
    const std::vector<AutomationPoint> points{{0, -6'000}, {512, 0}};
    auto graph = strip(2, std::make_unique<TrackFaderNode>(2, -3'000, 0, false), 64);
    const Rendered before = render(*graph, 0, 64, 64);
    CHECK(within(before.left[0], std::pow(10.0, -3'000 / 20'000.0)));
    FaderLanes incoming{gainCurve(points), {}};
    const auto violations = siann::rt::allocationViolations();
    {
        siann::rt::ScopedRealtimeThread realtime;
        graph->swapLanes(1, incoming);
    }
    CHECK(siann::rt::allocationViolations() == violations);
    CHECK(incoming.gain.empty());  // the node's old (empty) curve
    const Rendered after = render(*graph, 64, 64, 64);
    for (std::int64_t t = 0; t < 64; ++t) {
        CHECK(within(after.left[static_cast<std::size_t>(t)], gainAt(points, 64 + t)));
    }
    // Swapped back: the static fader again.
    graph->swapLanes(1, incoming);
    CHECK(!incoming.gain.empty());
    const Rendered back = render(*graph, 128, 64, 64);
    CHECK(within(back.left[0], std::pow(10.0, -3'000 / 20'000.0)));
    CHECK(graph->arrivalLatency(1) == 0);
}

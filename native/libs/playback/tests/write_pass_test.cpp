// m6a-write-passes (architecture spec, "Automation", Write modes, and
// "Gestures"): Write, Touch, Latch and Trim passes on the live rig, each one
// automation.write_pass revision per pass, on every lane target; the override
// heard over a reading lane and held until the pass's lanes are live; a pass
// committed while playing swaps lane tables without a duck; and the arm state as
// engine state that a removed target leaves.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <climits>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "siann/hash/jcs.hpp"
#include "siann/host/clap_plugin_host.hpp"
#include "siann/host/plugin_registry.hpp"
#include "siann/rt/realtime_thread.hpp"
#include "support/live_rig.hpp"

using namespace live_rig;
using graph::SendNode;
using graph::TrackFaderNode;
using playback::ArmedTarget;
using playback::LaneTargetRef;
using playback::PassEnded;
using playback::PassMode;

namespace {

constexpr std::uint32_t kGain = TrackFaderNode::kGainMilliDb;
constexpr std::uint32_t kPan = TrackFaderNode::kPan;
constexpr std::uint32_t kLevel = SendNode::kLevelMilliDb;

// Derived ids computed outside the code: "lane_" and the first 16 hex digits
// of sha256("<ref>/<param>").
constexpr const char* kTrackAGain = "lane_b9defe2b067927c3";
constexpr const char* kTrackBPan = "lane_f4af913144422aab";
constexpr const char* kBusGain = "lane_7e3ffd3c51e0a407";
constexpr const char* kBusPan = "lane_16217f616961442c";
constexpr const char* kSendLevel = "lane_3f767694ff60d3e9";
constexpr const char* kMasterGain = "lane_18cdaebbb9855582";

std::string addLane(const std::string& id, const std::string& ref, const std::string& param,
                    const std::string& points, bool read = true) {
    return R"({"op":"automation.add_lane","laneId":")" + id + R"(","target":{"ref":")" + ref + R"(","param":")" +
           param + R"("},"points":)" + points + (read ? "" : R"(,"read":false)") + "}";
}

// The rig's fixture with a bus fed by a post-fader send from trk_a.
void withBus(Fixture& f) {
    f.exec(R"({"op":"bus.add","busId":"bus_fx","name":"FX"})");
    f.exec(R"({"op":"send.add","sendId":"snd_a","trackId":"trk_a","busId":"bus_fx"})");
}

std::size_t revisionCount(const Fixture& f) {
    return f.session.history().revisions().size();
}

// The write_pass revisions committed after the first `from` revisions.
std::vector<const command::Revision*> passesSince(const Fixture& f, std::size_t from) {
    std::vector<const command::Revision*> out;
    const auto& revisions = f.session.history().revisions();
    for (std::size_t i = from; i < revisions.size(); ++i) {
        if (!revisions[i].commands.empty() && revisions[i].commands[0].op() == "automation.write_pass") {
            out.push_back(&revisions[i]);
        }
    }
    return out;
}

const json::Value& field(const command::Revision& revision, std::string_view key) {
    const json::Value* value = revision.commands.at(0).json.find(key);
    REQUIRE(value != nullptr);
    return *value;
}

std::int64_t frameField(const command::Revision& revision, std::string_view key) {
    return std::stoll(field(revision, key).asString());
}

std::vector<model::AutomationPoint> passPoints(const command::Revision& revision) {
    std::vector<model::AutomationPoint> out;
    for (const json::Value& p : field(revision, "points").asArray()) {
        out.push_back({std::stoll(p.find("position")->asString()), static_cast<std::int32_t>(p.find("value")->asNumber())});
    }
    return out;
}

// Pumps until the engine reports `count` ended passes (or a limit), and returns them.
std::vector<PassEnded> pumpUntilEnded(Live& live, std::size_t count = 1, int limit = 16) {
    std::vector<PassEnded> ended;
    for (int b = 0; b < limit && ended.size() < count; ++b) {
        live.pump(1);
        for (PassEnded& e : live.engine.takeEndedPasses()) {
            ended.push_back(std::move(e));
        }
    }
    return ended;
}

LaneTargetRef target(std::string ref, std::string param) {
    return LaneTargetRef{std::move(ref), std::move(param)};
}

PlaybackOptions stoppedOptions() {
    PlaybackOptions o = testOptions();
    o.playOnStart = false;
    return o;
}

}  // namespace

TEST_CASE("A Touch pass on a track pan commits one write_pass under the derived id and gesture.end commits nothing",
          "[playback][automation][write_pass]") {
    Fixture f;
    Live live(f.session);
    live.pump(4);
    live.engine.arm({target("track:trk_b", "pan")}, PassMode::touch, false, "tester");
    const std::size_t before = revisionCount(f);
    live.engine.beginGesture("trk_b", kPan);
    live.engine.updateGesture("trk_b", kPan, -5'000, 0);
    live.pump(3);
    live.engine.updateGesture("trk_b", kPan, 5'000, 0);
    live.pump(3);
    bool writing = false;
    CHECK(live.engine.endGesture("trk_b", kPan, "tester", "t", &writing) == nullptr);
    CHECK(writing);
    const std::vector<PassEnded> ended = pumpUntilEnded(live);
    REQUIRE(ended.size() == 1);
    CHECK(ended[0].laneId == kTrackBPan);
    CHECK(ended[0].mode == PassMode::touch);
    CHECK_FALSE(ended[0].trim);
    REQUIRE(ended[0].revision.has_value());
    CHECK(ended[0].captured >= 2);
    // Exactly one revision: the pass, no track.set_pan.
    CHECK(revisionCount(f) == before + 1);
    const auto passes = passesSince(f, before);
    REQUIRE(passes.size() == 1);
    CHECK(passes[0]->envelope.id == *ended[0].revision);
    CHECK(field(*passes[0], "laneId").asString() == kTrackBPan);
    CHECK(field(*passes[0], "mode").asString() == "touch");
    CHECK(passes[0]->commands[0].json.find("trim") == nullptr);
    CHECK(passes[0]->envelope.actor == "tester");
    const auto points = passPoints(*passes[0]);
    CHECK(points.front().value == -5'000);
    CHECK(points.back().value == 5'000);
    CHECK(frameField(*passes[0], "start") == points.front().position);
    CHECK(frameField(*passes[0], "end") >= points.back().position);
    // The lane reads, the static pan is untouched.
    const auto* lane = f.doc().automationLane(kTrackBPan);
    REQUIRE(lane != nullptr);
    CHECK(lane->read);
    CHECK(f.doc().track("trk_b")->pan == 0);
    live.pump(4);
    CHECK(revisionCount(f) == before + 1);
}

TEST_CASE("A value sent in the last block before stop is the pass's last point; a stopped gesture.end commits as in M5",
          "[playback][automation][write_pass]") {
    Fixture f;
    Live live(f.session);
    live.pump(4);
    live.engine.arm({target("track:trk_a", "gain")}, PassMode::touch, false, "tester");
    const std::size_t before = revisionCount(f);
    live.engine.beginGesture("trk_a", kGain);
    live.engine.updateGesture("trk_a", kGain, -1'000, 0);
    live.pump(3);
    live.engine.updateGesture("trk_a", kGain, -7'000, 0);
    live.pump(1);
    live.engine.transport().stop();
    const std::vector<PassEnded> ended = pumpUntilEnded(live);
    REQUIRE(ended.size() == 1);
    const auto passes = passesSince(f, before);
    REQUIRE(passes.size() == 1);
    CHECK(passPoints(*passes[0]).back().value == -7'000);
    CHECK(field(*passes[0], "laneId").asString() == kTrackAGain);
    // The gesture is still open, the transport stopped: no pass, a plain commit.
    bool writing = true;
    const command::Revision* plain = live.engine.endGesture("trk_a", kGain, "tester", "t", &writing);
    CHECK_FALSE(writing);
    REQUIRE(plain != nullptr);
    CHECK(plain->commands.at(0).op() == "track.set_gain");
    CHECK(revisionCount(f) == before + 2);
}

TEST_CASE("A stopped transport keeps the plain M5 commit of an armed target", "[playback][automation][write_pass]") {
    Fixture f;
    Live live(f.session, stoppedOptions());
    live.pump(2);
    live.engine.arm({target("track:trk_a", "gain")}, PassMode::touch, false, "tester");
    const std::size_t before = revisionCount(f);
    live.engine.beginGesture("trk_a", kGain);
    live.engine.updateGesture("trk_a", kGain, -4'000, 0);
    live.pump(3);
    bool writing = true;
    const command::Revision* revision = live.engine.endGesture("trk_a", kGain, "tester", "t", &writing);
    CHECK_FALSE(writing);
    REQUIRE(revision != nullptr);
    CHECK(revision->commands.at(0).op() == "track.set_gain");
    live.pump(4);
    CHECK(live.engine.takeEndedPasses().empty());
    CHECK(revisionCount(f) == before + 1);
}

TEST_CASE("A Write pass on a bus gain captures from arming to transport stop, gesture or not",
          "[playback][automation][write_pass]") {
    Fixture f;
    withBus(f);
    Live live(f.session);
    live.pump(4);
    const std::size_t before = revisionCount(f);
    live.engine.arm({target("bus:bus_fx", "gain")}, PassMode::write, false, "tester");
    live.pump(3);
    live.engine.beginGesture("bus:bus_fx", kGain);
    live.engine.updateGesture("bus:bus_fx", kGain, -3'000, 0);
    live.pump(2);
    bool writing = false;
    CHECK(live.engine.endGesture("bus:bus_fx", kGain, "tester", "t", &writing) == nullptr);
    CHECK(writing);
    live.pump(3);
    CHECK(revisionCount(f) == before);  // Write ends at transport stop
    live.engine.transport().stop();
    const std::vector<PassEnded> ended = pumpUntilEnded(live);
    REQUIRE(ended.size() == 1);
    CHECK(ended[0].mode == PassMode::write);
    const auto passes = passesSince(f, before);
    REQUIRE(passes.size() == 1);
    CHECK(revisionCount(f) == before + 1);
    CHECK(field(*passes[0], "laneId").asString() == kBusGain);
    const auto points = passPoints(*passes[0]);
    CHECK(points.front().value == 0);
    CHECK(points.back().value == -3'000);  // held after the gesture ended
    CHECK(f.doc().bus("bus_fx")->gain.milliDb == 0);
    CHECK(f.doc().automationLane(kBusGain)->read);
}

TEST_CASE("A Latch pass on a send level holds its last value until transport stop", "[playback][automation][write_pass]") {
    Fixture f;
    withBus(f);
    Live live(f.session);
    live.pump(4);
    live.engine.arm({target("send:snd_a", "level")}, PassMode::latch, false, "tester");
    const std::size_t before = revisionCount(f);
    live.engine.beginGesture("send:snd_a", kLevel);
    live.engine.updateGesture("send:snd_a", kLevel, -2'000, 0);
    live.pump(2);
    bool writing = false;
    CHECK(live.engine.endGesture("send:snd_a", kLevel, "tester", "t", &writing) == nullptr);
    CHECK(writing);
    const std::int64_t gestureEnded = live.engine.driver().playhead();
    live.pump(4);
    CHECK(revisionCount(f) == before);
    live.engine.transport().stop();
    const std::vector<PassEnded> ended = pumpUntilEnded(live);
    REQUIRE(ended.size() == 1);
    CHECK(ended[0].mode == PassMode::latch);
    const auto passes = passesSince(f, before);
    REQUIRE(passes.size() == 1);
    CHECK(field(*passes[0], "laneId").asString() == kSendLevel);
    CHECK(passPoints(*passes[0]).back().value == -2'000);
    CHECK(frameField(*passes[0], "end") > gestureEnded);
    CHECK(f.doc().send("snd_a")->level.milliDb == 0);
}

TEST_CASE("Master gain passes: the first creates the lane under the derived id, a later one reuses it; Trim without a "
          "lane runs untrimmed",
          "[playback][automation][write_pass]") {
    Fixture f;
    Live live(f.session);
    live.pump(4);
    live.engine.arm({target("master:master", "gain")}, PassMode::touch, true, "tester");
    const std::size_t before = revisionCount(f);
    for (const double value : {-1'500.0, -4'500.0}) {
        const bool first = value == -1'500.0;
        live.engine.beginGesture("master:master", kGain);
        live.engine.updateGesture("master:master", kGain, value, 0);
        live.pump(3);
        bool writing = false;
        CHECK(live.engine.endGesture("master:master", kGain, "tester", "t", &writing) == nullptr);
        CHECK(writing);
        const std::vector<PassEnded> ended = pumpUntilEnded(live);
        REQUIRE(ended.size() == 1);
        CHECK(ended[0].laneId == kMasterGain);
        CHECK(ended[0].mode == PassMode::touch);
        // The first pass found no reading lane with points: untrimmed. The
        // second trims the lane the first wrote (0 dB after it) by -4500.
        CHECK(ended[0].trim == !first);
        live.pump(2);
    }
    const auto passes = passesSince(f, before);
    REQUIRE(passes.size() == 2);
    CHECK(field(*passes[1], "laneId").asString() == kMasterGain);
    CHECK(passPoints(*passes[0]).front().value == -1'500);  // absolute, not a difference
    CHECK(passPoints(*passes[1]).front().value == -4'500);
    CHECK(f.doc().allAutomationLanes().size() == 1);
    CHECK(f.doc().master() == nullptr);  // the static master gain is untouched
}

TEST_CASE("A Trim pass with Touch writes the old lane plus the gesture's difference", "[playback][automation][write_pass]") {
    Fixture f;
    f.exec(addLane("aut_ta", "track:trk_a", "gain",
                   R"([{"position":"0","value":-6000},{"position":"200000","value":-6000}])"));
    Live live(f.session);
    live.pump(4);
    live.engine.arm({target("track:trk_a", "gain")}, PassMode::touch, true, "tester");
    const std::size_t before = revisionCount(f);
    live.engine.beginGesture("trk_a", kGain);  // starts at the static 0
    live.engine.updateGesture("trk_a", kGain, -3'000, 0);
    live.pump(4);
    bool writing = false;
    CHECK(live.engine.endGesture("trk_a", kGain, "tester", "t", &writing) == nullptr);
    CHECK(writing);
    const std::vector<PassEnded> ended = pumpUntilEnded(live);
    REQUIRE(ended.size() == 1);
    CHECK(ended[0].trim);
    CHECK(ended[0].laneId == "aut_ta");
    const auto passes = passesSince(f, before);
    REQUIRE(passes.size() == 1);
    CHECK(field(*passes[0], "trim").asBool());
    const std::int64_t start = frameField(*passes[0], "start");
    const std::int64_t end = frameField(*passes[0], "end");
    for (const auto& point : passPoints(*passes[0])) {
        CHECK(point.value == -9'000);  // -6000 + -3000, absolute in the command
    }
    for (const auto& point : f.doc().automationLane("aut_ta")->points) {
        if (point.position == start - 1 || point.position == end + 1 || point.position == 0 ||
            point.position == 200'000) {
            CHECK(point.value == -6'000);
        } else {
            CHECK(point.value == -9'000);
        }
    }
}

TEST_CASE("A pass on a lane with read false leaves it reading", "[playback][automation][write_pass]") {
    Fixture f;
    f.exec(addLane("aut_off", "track:trk_b", "gain", R"([{"position":"0","value":-12000}])", false));
    Live live(f.session);
    live.pump(4);
    live.engine.arm({target("track:trk_b", "gain")}, PassMode::touch, false, "tester");
    live.engine.beginGesture("trk_b", kGain);
    live.engine.updateGesture("trk_b", kGain, -2'000, 0);
    live.pump(2);
    (void)live.engine.endGesture("trk_b", kGain, "tester", "t");
    REQUIRE(pumpUntilEnded(live).size() == 1);
    CHECK(f.doc().automationLane("aut_off")->read);
}

TEST_CASE("A pass in which no block was processed commits nothing", "[playback][automation][write_pass]") {
    Fixture f;
    Live live(f.session);
    live.pump(4);
    live.engine.arm({target("track:trk_a", "gain")}, PassMode::touch, false, "tester");
    const std::size_t before = revisionCount(f);
    live.engine.beginGesture("trk_a", kGain);
    live.engine.updateGesture("trk_a", kGain, -6'000, 0);
    bool writing = false;
    (void)live.engine.endGesture("trk_a", kGain, "tester", "t", &writing);
    live.pump(6);
    CHECK(live.engine.takeEndedPasses().empty());
    CHECK(passesSince(f, before).empty());
}

TEST_CASE("A locate and a cycle wrap end the pass; each cycle pass is its own revision",
          "[playback][automation][write_pass]") {
    Fixture f;
    f.exec(R"({"op":"session.set_locators","left":"2048","right":"4096"})");
    Live live(f.session);
    live.pump(4);
    const std::size_t before = revisionCount(f);
    live.engine.arm({target("track:trk_a", "gain")}, PassMode::write, false, "tester");
    live.pump(3);
    live.engine.transport().locate(20'000);
    live.pump(6);
    live.engine.transport().stop();
    std::vector<PassEnded> ended = pumpUntilEnded(live, 2);
    REQUIRE(ended.size() == 2);
    auto passes = passesSince(f, before);
    REQUIRE(passes.size() == 2);
    CHECK(frameField(*passes[0], "end") < 20'000);
    CHECK(frameField(*passes[1], "start") >= 20'000);

    // Cycle: 2048 to 4096 is eight blocks; play from the left locator over two wraps.
    const std::size_t cycleStart = revisionCount(f);
    live.engine.setCycle(true);
    live.engine.transport().locate(2'048);
    live.engine.transport().play();
    live.pump(22);
    live.engine.transport().stop();
    ended = pumpUntilEnded(live, 3, 24);
    passes = passesSince(f, cycleStart);
    REQUIRE(passes.size() >= 3);
    for (const command::Revision* pass : passes) {
        CHECK(frameField(*pass, "start") >= 2'048);
        CHECK(frameField(*pass, "end") <= 4'095);
    }
    CHECK(frameField(*passes[0], "end") == 4'095);
}

TEST_CASE("The override is heard over a reading lane and holds until the pass's lanes are live",
          "[playback][automation][write_pass]") {
    Fixture f;
    f.exec(R"({"op":"track.set_mute","trackId":"trk_b","mute":true})");
    const Document unity = f.doc();  // trk_a at 0 dB, no lane: what the override sounds like
    f.exec(addLane("aut_q", "track:trk_a", "gain",
                   R"([{"position":"0","value":-20000},{"position":"100000","value":-20000}])"));
    Live live(f.session);
    live.pump(6);
    const auto reference = offline(unity, f.bundle(), 40 * kBlock);
    const auto quiet = offline(f.doc(), f.bundle(), 40 * kBlock);
    CHECK(matches(live, quiet, 2, 6));  // the lane is heard
    live.engine.arm({target("track:trk_a", "gain")}, PassMode::touch, false, "tester");
    live.engine.beginGesture("trk_a", kGain);
    live.engine.updateGesture("trk_a", kGain, 0, 0);
    live.pump(4);
    CHECK(matches(live, reference, 7, 10));  // the pass's value, not the lane's
    (void)live.engine.endGesture("trk_a", kGain, "tester", "t");
    live.pump(2);
    // The pass ended and committed after the first of these blocks; its lanes
    // were swapped in at the second: the override still held throughout.
    CHECK(matches(live, reference, 10, 12));
    live.pump(4);
    // Released: the old curve from the frame after the pass's end.
    CHECK_FALSE(matches(live, reference, 14, 16));
    CHECK(matches(live, quiet, 14, 16));
}

TEST_CASE("A pass committed while playing swaps lane tables without a duck", "[playback][automation][write_pass]") {
    constexpr int kBlocks = 40;
    auto run = [](bool withPass) {
        Fixture f;
        Live live(f.session);
        live.pump(10);
        if (withPass) {
            live.engine.arm({target("track:trk_a", "gain")}, PassMode::touch, false, "tester");
            live.engine.beginGesture("trk_a", kGain);  // never moves: the pass writes the static 0
            live.pump(5);
            (void)live.engine.endGesture("trk_a", kGain, "tester", "t");
        }
        live.pump(kBlocks - live.blockCount());
        if (withPass) {
            CHECK(f.doc().automationLane(kTrackAGain) != nullptr);
        }
        CHECK(live.engine.compileCount() == 1);  // nothing recompiled
        return live.out;
    };
    const auto undisturbed = run(false);
    const auto passed = run(true);
    CHECK(passed == undisturbed);
}

TEST_CASE("No duck around the swap with a latent insert either", "[playback][automation][write_pass][plugin]") {
    constexpr int kBlocks = 40;
    const host::PluginRegistry registry = [] {
        host::PluginRegistry r;
        r.addScanned("clap", SIANN_TEST_PLUGIN_CLAP, "org.siann.test-plugin");
        r.setProbed("clap", SIANN_TEST_PLUGIN_CLAP, "org.siann.test-plugin", "org.siann.test-plugin");
        r.approve("clap", SIANN_TEST_PLUGIN_CLAP, true);
        return r;
    }();
    auto run = [&registry](bool withPass) {
        Fixture f;
        f.exec(R"({"op":"plugin.insert","trackId":"trk_a","index":0,"slotId":"slt_1","descriptor":{"format":"clap",)"
               R"("uid":"org.siann.test-plugin","path":)" +
               jcs::canonicalize(json::Value(std::string(SIANN_TEST_PLUGIN_CLAP))) + R"(},"stateBlob":null})");
        host::ClapPluginHost host;
        PlaybackOptions options = testOptions();
        options.pluginHosts = playback::PluginHosts{{"clap", &host}};
        options.pluginRegistry = &registry;
        Live live(f.session, options);
        REQUIRE(live.engine.plugins().status("slt_1")->latencyFrames == 64);
        auto pump = [&](int blocks) {
            for (int b = 0; b < blocks; ++b) {
                live.device.pumpAll(1, live.out);
                host.runMainThreadCallbacks();
                live.engine.tick();
                live.engine.butler().runOnce();
                live.engine.tick();
            }
        };
        pump(10);
        if (withPass) {
            live.engine.arm({target("track:trk_b", "pan")}, PassMode::touch, false, "tester");
            live.engine.beginGesture("trk_b", kPan);
            pump(5);
            (void)live.engine.endGesture("trk_b", kPan, "tester", "t");
        }
        pump(kBlocks - live.blockCount());
        if (withPass) {
            CHECK(f.doc().automationLane(kTrackBPan) != nullptr);
        }
        CHECK(live.engine.compileCount() == 1);
        return live.out;
    };
    const auto undisturbed = run(false);
    const auto passed = run(true);
    CHECK(passed == undisturbed);
}

TEST_CASE("A pass on an auditioned branch commits there", "[playback][automation][write_pass][audition]") {
    Fixture f;
    withBus(f);
    Live live(f.session);
    live.pump(4);
    const command::BranchId branch = f.session.branch(f.session.history().head().envelope.id);
    live.engine.setGestureBranch(branch);
    live.engine.update(f.session.history().branchHead(branch).document);
    live.pump(2);
    const std::string mainHead = f.session.history().head().envelope.id;
    live.engine.arm({target("bus:bus_fx", "pan")}, PassMode::touch, false, "tester");
    live.engine.beginGesture("bus:bus_fx", kPan);
    live.engine.updateGesture("bus:bus_fx", kPan, 4'000, 0);
    live.pump(3);
    (void)live.engine.endGesture("bus:bus_fx", kPan, "tester", "t");
    const std::vector<PassEnded> ended = pumpUntilEnded(live);
    REQUIRE(ended.size() == 1);
    CHECK(ended[0].branch == branch);
    CHECK(f.session.history().head().envelope.id == mainHead);
    const command::Revision& tip = f.session.history().branchHead(branch);
    REQUIRE(tip.commands.size() == 1);
    CHECK(tip.commands[0].op() == "automation.write_pass");
    CHECK(tip.document.automationLane(kBusPan) != nullptr);
    CHECK(f.doc().automationLane(kBusPan) == nullptr);
}

TEST_CASE("A stopped bus pan gesture commits one bus.set_pan", "[playback][automation][write_pass]") {
    Fixture f;
    withBus(f);
    Live live(f.session, stoppedOptions());
    live.pump(2);
    live.engine.beginGesture("bus:bus_fx", kPan);
    live.engine.updateGesture("bus:bus_fx", kPan, -2'500, 0);
    live.pump(2);
    const command::Revision* revision = live.engine.endGesture("bus:bus_fx", kPan, "tester", "t");
    REQUIRE(revision != nullptr);
    CHECK(revision->commands.at(0).op() == "bus.set_pan");
    CHECK(revision->document.bus("bus_fx")->pan == -2'500);
}

TEST_CASE("The arm state: per target, validated, at most 64, and a removed target disarms",
          "[playback][automation][arm]") {
    Fixture f;
    withBus(f);
    Live live(f.session, stoppedOptions());
    auto& engine = live.engine;
    const auto state = engine.arm({target("track:trk_b", "pan"), target("master:master", "gain")}, PassMode::latch,
                                  true, "tester");
    REQUIRE(state.size() == 2);
    CHECK(state[0] == ArmedTarget{target("master:master", "gain"), PassMode::latch, true});  // sorted by ref
    CHECK(state[1] == ArmedTarget{target("track:trk_b", "pan"), PassMode::latch, true});
    CHECK(engine.armState() == state);
    // Arming changes no document.
    const std::size_t revisions = revisionCount(f);
    auto code = [&](const std::vector<LaneTargetRef>& targets, PassMode mode, bool trim) {
        try {
            engine.arm(targets, mode, trim, "tester");
        } catch (const playback::ArmError& error) {
            return error.code();
        }
        return std::string("no error");
    };
    CHECK(code({target("track:trk_a", "mute")}, PassMode::write, false) == "invalid_params");
    CHECK(code({target("plugin_slot:slt_1", "gain")}, PassMode::write, false) == "invalid_params");
    CHECK(code({target("track:trk_a", "gain")}, PassMode::write, true) == "invalid_params");
    CHECK(code({target("track:trk_a", "gain")}, PassMode::off, true) == "invalid_params");
    CHECK(code({target("track:trk_9", "gain")}, PassMode::write, false) == "not_found");
    // All or nothing: one bad target arms none.
    CHECK(code({target("track:trk_a", "gain"), target("bus:bus_9", "gain")}, PassMode::touch, false) == "not_found");
    CHECK(engine.armState().size() == 2);
    CHECK(revisionCount(f) == revisions);

    // A revision that removes an armed target's entity disarms it; undo does not re-arm.
    engine.arm({target("send:snd_a", "level"), target("bus:bus_fx", "gain")}, PassMode::write, false, "tester");
    CHECK(engine.armState().size() == 4);
    f.exec(R"({"op":"send.remove","sendId":"snd_a"})");
    engine.update(f.doc());
    CHECK(engine.armState().size() == 3);
    f.session.undo("test", "t");
    engine.update(f.doc());
    CHECK(engine.armState().size() == 3);
    f.exec(R"({"op":"track.set_gain","trackId":"trk_b","gainMilliDb":-1000})");
    engine.update(f.doc());
    CHECK(engine.armState().size() == 3);
    engine.arm({target("master:master", "gain")}, PassMode::off, false, "tester");
    CHECK(engine.armState().size() == 2);

    // At most 64 targets.
    for (int i = 0; i < 70; ++i) {
        f.exec(addTrack("trk_x" + std::to_string(i), 1));
    }
    engine.update(f.doc());
    std::vector<LaneTargetRef> many;
    for (int i = 0; i < 63; ++i) {
        many.push_back(target("track:trk_x" + std::to_string(i), "gain"));
    }
    CHECK(code(many, PassMode::touch, false) == "too_many_armed");
    many.resize(62);
    CHECK(code(many, PassMode::touch, false) == "no error");
    CHECK(engine.armState().size() == 64);
}

TEST_CASE("Write passes allocate nothing on the audio thread", "[playback][automation][write_pass][rt]") {
    Fixture f;
    withBus(f);
    Live live(f.session);
    live.pump(4);
    const auto before = rt::allocationViolations();
    live.engine.arm({target("track:trk_a", "gain"), target("send:snd_a", "level")}, PassMode::write, false, "tester");
    live.engine.beginGesture("trk_a", kGain);
    for (int b = 0; b < 6; ++b) {
        live.engine.updateGesture("trk_a", kGain, -500.0 * b, 0);
        live.pump(1);
    }
    (void)live.engine.endGesture("trk_a", kGain, "tester", "t");
    live.engine.transport().stop();
    REQUIRE(pumpUntilEnded(live, 2).size() == 2);
    CHECK(rt::allocationViolations() == before);
}

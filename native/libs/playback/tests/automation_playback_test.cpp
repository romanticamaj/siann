// m6a-lanes (architecture spec, "Automation", Lanes and evaluation, and "Two
// channels into the audio thread"): the realtime graph evaluates the same
// segments as renderOffline, so the two renders are sample-identical, through a
// locate, a cycle wrap and a lane edit while playing, without allocating on the
// audio thread.

#include <catch2/catch_test_macros.hpp>

#include <cstdint>
#include <string>
#include <vector>

#include "siann/rt/realtime_thread.hpp"
#include "support/live_rig.hpp"

using namespace live_rig;

namespace {

std::string addLane(const std::string& id, const std::string& ref, const std::string& param,
                    const std::string& points) {
    return R"({"op":"automation.add_lane","laneId":")" + id + R"(","target":{"ref":")" + ref + R"(","param":")" +
           param + R"("},"points":)" + points + "}";
}

// The rig's two tracks, a bus fed by a post-fader send from trk_a and by trk_b's
// output, and a lane on every built-in target. Points fall mid-block (kBlock is
// 256), one pair one frame apart.
void automatedSession(Fixture& f) {
    f.exec(R"({"op":"bus.add","busId":"bus_fx","name":"FX"})");
    f.exec(R"({"op":"send.add","sendId":"snd_a","trackId":"trk_a","busId":"bus_fx"})");
    f.exec(R"({"op":"track.set_output","trackId":"trk_b","output":{"busId":"bus_fx"}})");
    f.exec(addLane("aut_tg", "track:trk_a", "gain",
                   R"([{"position":"1000","value":0},{"position":"1001","value":-6000},)"
                   R"({"position":"20003","value":-500},{"position":"41111","value":-30000}])"));
    f.exec(addLane("aut_tp", "track:trk_b", "pan",
                   R"([{"position":"3333","value":-10000},{"position":"30001","value":10000}])"));
    f.exec(addLane("aut_bg", "bus:bus_fx", "gain",
                   R"([{"position":"5000","value":-12000},{"position":"25555","value":0}])"));
    f.exec(addLane("aut_sl", "send:snd_a", "level",
                   R"([{"position":"0","value":-2147483648},{"position":"12345","value":-3000}])"));
    f.exec(addLane("aut_mg", "master:master", "gain",
                   R"([{"position":"7777","value":-1000},{"position":"9999","value":-7000},)"
                   R"({"position":"10000","value":0}])"));
}

PlaybackOptions stoppedOptions() {
    PlaybackOptions o = testOptions();
    o.playOnStart = false;
    return o;
}

// One block at a time: pump, tick, butler, tick.
struct Runner {
    Live& live;
    std::vector<std::vector<float>> block{2};

    const std::vector<std::vector<float>>& step() {
        block[0].clear();
        block[1].clear();
        live.device.pumpAll(1, block);
        live.engine.tick();
        live.engine.butler().runOnce();
        live.engine.tick();
        return block;
    }

    const std::vector<std::vector<float>>& untilPlaying(int limit = 64) {
        for (int i = 0; i < limit; ++i) {
            step();
            if (live.engine.driver().playing()) {
                return block;
            }
        }
        FAIL("the transport never started");
        return block;
    }
};

// The timeline position of each output frame from `position`, wrapping from
// `right` to `left` while `cycle` is on.
struct Expected {
    const std::vector<std::vector<float>>& reference;
    std::int64_t position;
    std::int64_t left;
    std::int64_t right;
    bool cycle = true;
    std::int64_t wraps = 0;

    std::size_t compare(const std::vector<std::vector<float>>& block) {
        std::size_t mismatches = 0;
        for (std::size_t i = 0; i < block[0].size(); ++i) {
            const auto at = static_cast<std::size_t>(position);
            if (at >= reference[0].size() || block[0][i] != reference[0][at] || block[1][i] != reference[1][at]) {
                ++mismatches;
            }
            advance();
        }
        return mismatches;
    }

    void skip(std::size_t frames) {
        for (std::size_t i = 0; i < frames; ++i) {
            advance();
        }
    }

    void advance() {
        ++position;
        if (cycle && position == right) {
            position = left;
            ++wraps;
        }
    }
};

bool silent(const std::vector<float>& v) {
    for (const float s : v) {
        if (s != 0.0f) {
            return false;
        }
    }
    return true;
}

}  // namespace

TEST_CASE("Realtime with automation lanes is sample-identical to renderOffline after the fade-in",
          "[playback][automation]") {
    Fixture f;
    automatedSession(f);
    const int n = 50'000 / kBlock + 4;
    Live p(f.session);
    p.pump(n);
    const auto reference = offline(f.doc(), f.bundle(), static_cast<std::int64_t>(n) * kBlock);
    CHECK(matches(p, reference, 1, n));
    CHECK_FALSE(silent(blocks(p.out[0], 1, n)));
    CHECK(p.engine.underruns() == 0);
    // The lanes are heard: without them the render differs.
    Document unread = f.doc();
    for (const char* id : {"aut_tg", "aut_tp", "aut_bg", "aut_sl", "aut_mg"}) {
        unread = command::prepare(unread, cmd(R"({"op":"automation.set_read","laneId":")" + std::string(id) +
                                              R"(","read":false})"))
                     .result;
    }
    CHECK_FALSE(blocks(offline(unread, f.bundle(), static_cast<std::int64_t>(n) * kBlock)[0], 1, n) ==
                blocks(p.out[0], 1, n));
}

TEST_CASE("A locate into the middle of a segment plays the offline render from the end of the duck",
          "[playback][automation][locate]") {
    Fixture f;
    automatedSession(f);
    const auto reference = offline(f.doc(), f.bundle(), 50'000);
    Live live(f.session, stoppedOptions());
    live.engine.transport().locate(500);
    live.engine.transport().play();
    Runner run{live};
    run.untilPlaying();
    for (int b = 0; b < 8; ++b) {
        run.step();
    }
    constexpr std::int64_t target = 15'001;  // inside every lane's segment, not on a block boundary
    live.engine.transport().locate(target);
    const std::uint64_t generation = live.engine.transport().generation();
    for (int b = 0; b < 64 && live.engine.driver().appliedLocate() < generation; ++b) {
        run.step();
    }
    REQUIRE(live.engine.driver().appliedLocate() >= generation);
    const std::int64_t at = live.engine.driver().playhead();
    REQUIRE(at >= target);
    Expected expected{reference, at, 0, 0, false};
    expected.skip(run.step()[0].size());  // the rise from the target
    std::size_t mismatches = 0;
    while (expected.position < 45'000) {
        mismatches += expected.compare(run.step());
    }
    CHECK(mismatches == 0);
    CHECK(live.engine.underruns() == 0);
}

TEST_CASE("A cycle whose range crosses lane segments nulls against the range laid end to end",
          "[playback][automation][cycle][null]") {
    Fixture f;
    automatedSession(f);
    constexpr std::int64_t left = 8'003;    // inside the master's segments and the send's
    constexpr std::int64_t right = 31'007;  // past the pan's last point and the bus's
    static_assert(left % kBlock != 0 && right % kBlock != 0);
    f.exec(R"({"op":"session.set_locators","left":")" + std::to_string(left) + R"(","right":")" +
           std::to_string(right) + R"("})");
    const auto reference = offline(f.doc(), f.bundle(), right);

    Live live(f.session, stoppedOptions());
    live.engine.setCycle(true);
    live.engine.transport().locate(left - 3'000);
    live.engine.transport().play();
    Runner run{live};
    Expected expected{reference, left - 3'000, left, right};
    expected.skip(run.untilPlaying()[0].size());
    std::size_t mismatches = 0;
    while (expected.wraps < 3) {
        mismatches += expected.compare(run.step());
    }
    CHECK(mismatches == 0);
    CHECK(live.engine.underruns() == 0);
    CHECK(live.engine.transport().lateLocates() == 0);
}

// m6a-write-passes (spec, "Automation", Write modes, item 9): a revision whose
// diff holds only lanes swaps the live graph's lane tables, without a duck and
// without a compile; m6a-lanes recompiled and ducked here.
TEST_CASE("An automation.set_points revision while playing swaps the lanes and plays the new document's render",
          "[playback][automation][live]") {
    Fixture f;
    automatedSession(f);
    Live p(f.session);
    p.pump(20);
    const realtime::DiskStream* streamA = p.engine.streamFor("trk_a");
    const std::size_t compiles = p.engine.compileCount();
    const auto before = offline(f.doc(), f.bundle(), 60 * kBlock);

    f.exec(R"({"op":"automation.set_points","laneId":"aut_tg","points":[{"position":"6001","value":-12000},)"
           R"({"position":"9000","value":0}]})");
    const auto allocations = rt::allocationViolations();
    p.engine.update(f.doc());
    p.pump(40);

    CHECK(p.engine.compileCount() == compiles);
    CHECK(p.engine.streamFor("trk_a") == streamA);
    CHECK(p.lastDuckBlock() < 0);  // no graph was ever sent
    // The swap lands at the next block: the old render before it, the new one from it.
    const auto reference = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, before, 1, 20));
    CHECK(matches(p, reference, 20, p.blockCount()));
    CHECK_FALSE(matches(p, before, 20, p.blockCount()));
    CHECK(p.engine.underruns() == 0);
    CHECK(rt::allocationViolations() == allocations);

    // A lane added and a lane removed while playing swap too.
    f.exec(addLane("aut_new", "track:trk_b", "gain", R"([{"position":"20000","value":-9000}])"));
    p.engine.update(f.doc());
    p.pump(10);
    const auto added = offline(f.doc(), f.bundle(), framesOf(p) + 10 * kBlock);
    f.exec(R"({"op":"automation.remove_lane","laneId":"aut_new"})");
    p.engine.update(f.doc());
    p.pump(10);
    CHECK(p.engine.compileCount() == compiles);
    CHECK(matches(p, added, 61, 70));
    const auto removed = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, removed, 70, p.blockCount()));
}

TEST_CASE("No allocations on the audio thread while lanes are evaluated, across gestures and cycle wraps",
          "[playback][automation][rt]") {
    Fixture f;
    automatedSession(f);
    f.exec(R"({"op":"session.set_locators","left":"9001","right":"12345"})");
    Live live(f.session, stoppedOptions());
    live.engine.setCycle(true);
    live.engine.transport().locate(9'001);
    live.engine.transport().play();
    Runner run{live};
    run.untilPlaying();
    for (int b = 0; b < 20; ++b) {
        run.step();
    }
    const auto before = rt::allocationViolations();
    const std::string trackA = "trk_a";
    live.engine.beginGesture(trackA, graph::TrackFaderNode::kGainMilliDb);
    for (int b = 0; b < 200; ++b) {
        live.engine.updateGesture(trackA, graph::TrackFaderNode::kGainMilliDb, -100.0 * (b % 40), 32);
        live.engine.updateGesture("trk_b", graph::TrackFaderNode::kPan, 100.0 * (b % 30), 16);
        run.step();
    }
    CHECK(rt::allocationViolations() == before);
    CHECK(live.engine.underruns() == 0);
}

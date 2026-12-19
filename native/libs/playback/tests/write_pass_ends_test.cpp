// m6a-write-passes, the decisions of 2026-12-19 (architecture spec,
// "Automation", Write modes): hold points, the Trim reference over a cycle,
// passes that end together, a stop followed by a locate, a target removed while
// its pass runs, and what a recompile or a lost device does to a running pass.
// Constant sources, so a level reads straight off the output.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <functional>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>

#include "siann/command/automation_pass.hpp"
#include "support/write_pass_rig.hpp"

using namespace write_pass_rig;

namespace {

constexpr std::int64_t kSecond = 48'000;

double amplitude(double milliDb) {
    return std::pow(10.0, milliDb / 20'000.0);
}

bool near(float value, double expected) {
    return std::abs(static_cast<double>(value) - expected) < 1e-3;
}

// One stereo track per entry of `levels` (t1, t2, ...), each playing that
// constant from 0.
struct Dc {
    TempDir dir;
    Session session;

    explicit Dc(std::vector<float> levels = {1.0f}, std::int64_t frames = 12 * kSecond)
        : session(Session::create(dir.path() / "Song.siann", Document::create("Song", 48'000), "test", "t0")) {
        for (std::size_t i = 0; i < levels.size(); ++i) {
            const std::string n = std::to_string(i + 1);
            media::AudioBuffer b;
            b.info = media::AudioInfo{2, 48'000, frames};
            b.samples.assign(static_cast<std::size_t>(frames * 2), levels[i]);
            const fs::path file = dir.path() / ("dc" + n + ".wav");
            io::writeFileAtomic(file, media::encodeWavFloat32(b));
            session::importMedia(session, file, "med_" + n, "test", "t");
            exec(addTrack("t" + n));
            exec(place("clp_" + n, "t" + n, "med_" + n, 0, 0, frames));
        }
    }

    void exec(const std::string& json) { session.commit({cmd(json)}, "test", "t"); }
    const Document& doc() const { return session.history().head().document; }
    std::vector<const command::Revision*> passes() const {
        std::vector<const command::Revision*> out;
        for (const command::Revision& revision : session.history().revisions()) {
            if (!revision.commands.empty() && revision.commands[0].op() == "automation.write_pass") {
                out.push_back(&revision);
            }
        }
        return out;
    }
    std::size_t revisions() const { return session.history().revisions().size(); }
    std::int32_t laneAt(const std::string& ref, const std::string& param, std::int64_t position) const {
        const model::AutomationLane* lane = doc().laneFor(ref, param);
        REQUIRE(lane != nullptr);
        REQUIRE_FALSE(lane->points.empty());
        return command::curveValueAt(lane->points, param, position);
    }
};

// Moves an open gesture; the dispatcher's tick makes the value the next block's.
void set(Live& live, const std::string& track, double value) {
    live.engine.updateGesture(track, kGain, value, 0);
    live.engine.tick();
}

// Pumps one block at a time until `done`, at most `limit`.
void pumpUntil(Live& live, const std::function<bool()>& done, int limit = 4'000) {
    for (int b = 0; b < limit && !done(); ++b) {
        live.pump(1);
    }
    REQUIRE(done());
}

// Starts a stopped engine: the next block rolls.
void startRolling(Live& live) {
    live.engine.transport().play();
    live.engine.tick();
    live.engine.butler().runOnce();
    live.engine.tick();
}

constexpr const char* kLaneAtMinus6 = R"([{"position":"0","value":-6000}])";
constexpr const char* kSecondCycle = R"({"op":"session.set_locators","left":"0","right":"48000"})";

// A stopped engine with a -6 dB lane on t1, a one-second cycle, and a Touch
// gesture with Trim open at -3 dB; startRolling() begins the first pass at 0.
struct TrimCycle {
    Dc f;
    std::optional<Live> live;

    TrimCycle() {
        f.exec(addLane("aut_1", "track:t1", "gain", kLaneAtMinus6));
        f.exec(kSecondCycle);
        live.emplace(f.session, stoppedOptions());
        live->pump(2);
        live->engine.setCycle(true);
        live->engine.arm({target("track:t1", "gain")}, PassMode::touch, true, "tester");
        live->engine.beginGesture("t1", kGain);
        set(*live, "t1", -3'000);
        startRolling(*live);
    }
    // Until the playhead is at or past `position` of cycle `cycle` (from 1).
    void until(int cycle, std::int64_t position) {
        pumpUntil(*live, [&] {
            return live->engine.driver().cycleWraps() == static_cast<std::uint64_t>(cycle - 1) &&
                   live->engine.driver().playhead() >= position;
        });
    }
    void end() { (void)live->engine.endGesture("t1", kGain, "tester", "t"); }
};

}  // namespace

// ---- decision 1: hold points ----------------------------------------------------

TEST_CASE("A fader held for ten seconds and then moved is written as a hold and a step, not a ramp",
          "[playback][automation][write_pass][hold]") {
    Dc f;
    Live live(f.session, stoppedOptions());
    live.pump(2);
    live.engine.arm({target("track:t1", "gain")}, PassMode::touch, false, "tester");
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", 0);
    startRolling(live);
    pumpUntil(live, [&] { return live.engine.driver().playhead() == 10 * kSecond; });
    set(live, "t1", -10'000);
    live.pump(1);
    (void)live.engine.endGesture("t1", kGain, "tester", "t");
    live.engine.tick();  // the close is the next block's
    const std::vector<PassEnded> ended = pumpUntilEnded(live);
    REQUIRE(ended.size() == 1);
    CHECK(ended[0].captured == 3);
    CHECK(ended[0].thinned == 0);
    REQUIRE(f.passes().size() == 1);
    CHECK(passPoints(*f.passes()[0]) ==
          std::vector<model::AutomationPoint>{{0, 0}, {479'999, 0}, {480'000, -10'000}, {480'255, -10'000}});
    const auto rendered = offline(f.doc(), f.session.bundlePath(), 480'256);
    CHECK(near(rendered[0][240'000], 1.0));
    CHECK(near(rendered[0][479'999], 1.0));
    CHECK(near(rendered[0][480'000], amplitude(-10'000)));
}

// ---- decision 2: Trim over a cycle ------------------------------------------------

TEST_CASE("Trim over a cycle: each pass writes the entry's reference plus the difference, and the level never moves",
          "[playback][automation][write_pass][trim]") {
    TrimCycle t;
    Live& live = *t.live;
    const int first = live.blockCount();
    t.until(4, kSecond / 2);
    t.end();
    t.until(7, 0);
    const int last = live.blockCount();
    live.engine.transport().stop();
    live.pump(4);

    const std::vector<PassEnded> ended = live.engine.takeEndedPasses();
    REQUIRE(ended.size() == 4);
    for (const PassEnded& e : ended) {
        CHECK(e.trim);
        CHECK(e.revision.has_value());
    }
    const auto passes = t.f.passes();
    REQUIRE(passes.size() == 4);  // a pass that changes nothing in the document is a revision too
    for (const command::Revision* pass : passes) {
        for (const model::AutomationPoint& point : passPoints(*pass)) {
            CHECK(point.value == -9'000);
        }
        const std::int64_t start = frameField(*pass, "start");
        const std::int64_t end = frameField(*pass, "end");
        for (const model::AutomationPoint& point : pass->document.laneFor("track:t1", "gain")->points) {
            if (point.position >= start && point.position <= end) {
                CHECK(point.value == -9'000);
            }
        }
    }
    // After the start's rise: the same level in every block until the stop.
    for (int i = (first + 2) * kBlock; i < last * kBlock; ++i) {
        const float v = live.out[0][static_cast<std::size_t>(i)];
        if (!near(v, amplitude(-9'000))) {
            FAIL_CHECK("frame " << i % kBlock << " of block " << i / kBlock - first << " is " << v);
            break;
        }
    }
}

TEST_CASE("Trim over a cycle: a move in the second cycle is the reference plus the new difference",
          "[playback][automation][write_pass][trim]") {
    TrimCycle t;
    t.until(2, 10'000);
    set(*t.live, "t1", -5'000);
    t.until(4, 5'000);
    CHECK(t.f.laneAt("track:t1", "gain", 5'000) == -11'000);
    CHECK(t.f.laneAt("track:t1", "gain", 30'000) == -11'000);
}

TEST_CASE("Trim: a touch re-taken in the same cycle adds to what the first one wrote",
          "[playback][automation][write_pass][trim]") {
    TrimCycle t;
    t.until(2, 1'000);
    t.end();
    t.until(2, kSecond / 2);
    t.live->engine.beginGesture("t1", kGain);
    set(*t.live, "t1", -2'000);
    t.until(3, kSecond / 2);
    t.end();
    t.live->pump(6);
    CHECK(t.f.laneAt("track:t1", "gain", 30'000) == -11'000);
}

TEST_CASE("Trim: a touch re-taken before the first one's pass is committed waits for it and adds to it",
          "[playback][automation][write_pass][trim]") {
    TrimCycle t;
    t.until(2, 1'000);
    // Released and taken again with no tick between.
    t.end();
    t.live->engine.beginGesture("t1", kGain);
    t.live->engine.updateGesture("t1", kGain, -2'000, 0);
    t.until(3, 1'000);
    t.end();
    t.live->pump(6);
    for (const command::Revision* pass : t.f.passes()) {
        const std::int64_t start = frameField(*pass, "start");
        if (start > 1'000) {
            // The second touch's: on what the first wrote, from its first point on.
            for (const model::AutomationPoint& point : passPoints(*pass)) {
                CHECK(point.value == -11'000);
            }
        }
    }
    CHECK(t.f.laneAt("track:t1", "gain", 500) == -11'000);
    CHECK(t.f.laneAt("track:t1", "gain", 30'000) == -11'000);
}

TEST_CASE("Trim: a lane edited while the entry is open is heard only once it is released",
          "[playback][automation][write_pass][trim]") {
    Dc f;
    f.exec(addLane("aut_1", "track:t1", "gain", kLaneAtMinus6));
    Live live(f.session, stoppedOptions());
    live.pump(2);
    live.engine.arm({target("track:t1", "gain")}, PassMode::touch, true, "tester");
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", -3'000);
    startRolling(live);
    const int first = live.blockCount();
    live.pump(60);
    f.exec(R"({"op":"automation.set_points","laneId":"aut_1","points":[{"position":"0","value":-20000}]})");
    live.engine.update(f.doc());
    pumpUntil(live, [&] { return live.engine.driver().playhead() >= kSecond; });
    const int last = live.blockCount();
    live.engine.transport().stop();
    REQUIRE(pumpUntilEnded(live).size() == 1);
    const std::int64_t end = frameField(*f.passes().back(), "end");
    CHECK(f.laneAt("track:t1", "gain", 100) == -9'000);
    CHECK(f.laneAt("track:t1", "gain", end) == -9'000);
    CHECK(f.laneAt("track:t1", "gain", end + 1) == -20'000);
    CHECK(std::all_of(live.out[0].begin() + (first + 2) * kBlock, live.out[0].begin() + last * kBlock,
                      [](float v) { return near(v, amplitude(-9'000)); }));
}

TEST_CASE("Whether an entry trims is decided when it opens, for all its passes",
          "[playback][automation][write_pass][trim]") {
    Dc f;
    f.exec(addLane("aut_1", "track:t1", "gain", kLaneAtMinus6, false));
    f.exec(R"({"op":"session.set_locators","left":"0","right":"9600"})");
    Live live(f.session, stoppedOptions());
    live.pump(2);
    live.engine.setCycle(true);
    live.engine.arm({target("track:t1", "gain")}, PassMode::touch, true, "tester");
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", -3'000);
    startRolling(live);
    pumpUntil(live, [&] { return live.engine.driver().cycleWraps() == 2; });
    live.pump(3);
    live.engine.transport().stop();
    live.pump(4);
    const std::vector<PassEnded> ended = live.engine.takeEndedPasses();
    REQUIRE(ended.size() == 3);
    for (const PassEnded& e : ended) {
        CHECK_FALSE(e.trim);
    }
    CHECK(passPoints(*f.passes().back()).back().value == -3'000);
}

TEST_CASE("Trim with Latch holds the difference after the gesture until the stop",
          "[playback][automation][write_pass][trim]") {
    Dc f;
    f.exec(addLane("aut_1", "track:t1", "gain", kLaneAtMinus6));
    Live live(f.session);
    live.pump(8);
    live.engine.arm({target("track:t1", "gain")}, PassMode::latch, true, "tester");
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", -3'000);
    live.pump(4);
    bool writing = false;
    (void)live.engine.endGesture("t1", kGain, "tester", "t", &writing);
    CHECK(writing);
    live.pump(10);
    CHECK(near(live.out[0].back(), amplitude(-9'000)));
    // Taken again inside the open entry: the same reference and start value.
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", -4'000);
    live.pump(4);
    (void)live.engine.endGesture("t1", kGain, "tester", "t");
    const std::int64_t released = live.engine.driver().playhead();
    live.pump(4);
    CHECK(near(live.out[0].back(), amplitude(-10'000)));
    live.engine.transport().stop();
    const std::vector<PassEnded> ended = pumpUntilEnded(live);
    REQUIRE(ended.size() == 1);
    CHECK(ended[0].trim);
    CHECK(ended[0].mode == PassMode::latch);
    CHECK(frameField(*f.passes()[0], "end") > released);
    CHECK(passPoints(*f.passes()[0]).front().value == -9'000);
    CHECK(passPoints(*f.passes()[0]).back().value == -10'000);
}

// ---- decision 3: passes that end together ------------------------------------------

TEST_CASE("Two passes that end in one tick are two revisions and one lane table, and nothing ducks",
          "[playback][automation][write_pass][together]") {
    Dc f({0.5f, 0.25f});
    f.exec(R"({"op":"session.set_locators","left":"0","right":"9600"})");
    Live live(f.session, stoppedOptions());
    live.pump(2);
    live.engine.setCycle(true);
    live.engine.arm({target("track:t1", "gain"), target("track:t2", "gain")}, PassMode::write, false, "tester");
    startRolling(live);
    const int first = live.blockCount();
    const std::size_t revisions = f.revisions();
    const std::size_t compiles = live.engine.compileCount();
    const std::uint64_t swaps = live.engine.driver().laneSwapsSent();
    pumpUntil(live, [&] { return live.engine.driver().cycleWraps() == 1; });
    live.pump(6);
    CHECK(f.revisions() == revisions + 2);
    CHECK(live.engine.takeEndedPasses().size() == 2);
    CHECK(live.engine.compileCount() == compiles);
    CHECK(live.engine.driver().laneSwapsSent() == swaps + 1);
    CHECK(std::all_of(live.out[0].begin() + (first + 2) * kBlock, live.out[0].end(),
                      [](float v) { return near(v, 0.75); }));
}

TEST_CASE("A lane revision that finds a swap unacknowledged waits for the next table",
          "[playback][automation][write_pass][together]") {
    Dc f({0.5f, 0.25f});
    f.exec(addLane("aut_1", "track:t1", "gain", R"([{"position":"0","value":0}])"));
    f.exec(addLane("aut_2", "track:t2", "gain", R"([{"position":"0","value":0}])"));
    Live live(f.session);
    live.pump(8);
    const std::size_t compiles = live.engine.compileCount();
    const std::uint64_t swaps = live.engine.driver().laneSwapsSent();
    // No callback runs between the two.
    f.exec(R"({"op":"automation.set_points","laneId":"aut_1","points":[{"position":"0","value":-6000}]})");
    live.engine.update(f.doc());
    live.engine.tick();
    f.exec(R"({"op":"automation.set_points","laneId":"aut_2","points":[{"position":"0","value":-6000}]})");
    live.engine.update(f.doc());
    live.engine.tick();
    live.pump(4);
    CHECK(live.engine.compileCount() == compiles);
    CHECK(live.engine.driver().laneSwapsSent() == swaps + 2);
    const float low = *std::min_element(live.out[0].begin() + 2 * kBlock, live.out[0].end());
    CHECK(near(low, 0.75 * amplitude(-6'000)));
    CHECK(near(live.out[0].back(), 0.75 * amplitude(-6'000)));
}

TEST_CASE("A pass that ends behind a structural edit joins its compile, and the value holds until that graph is live",
          "[playback][automation][write_pass][together]") {
    Dc f({0.5f, 0.25f});
    f.exec(addLane("aut_1", "track:t1", "gain", kLaneAtMinus6));
    Live live(f.session);
    live.pump(8);
    live.engine.arm({target("track:t1", "gain")}, PassMode::touch, false, "tester");
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", 0);
    live.pump(8);
    (void)live.engine.endGesture("t1", kGain, "tester", "t");
    live.engine.tick();  // the close is on its way
    const std::size_t compiles = live.engine.compileCount();
    const int edited = live.blockCount();
    f.exec(addTrack("t3"));
    live.device.pumpAll(1, live.out);  // ends the pass; no tick yet
    live.engine.update(f.doc());       // the structural edit is pending when it commits
    live.pump(12);
    REQUIRE(f.passes().size() == 1);
    CHECK(live.engine.compileCount() == compiles + 1);
    // Up to the duck the pass's 0 dB is heard, never the lane's -6 dB.
    const int duck = live.lastDuckBlock() + 1;  // one block was pumped outside pump()
    REQUIRE(duck > edited);
    CHECK(std::all_of(live.out[0].begin() + edited * kBlock, live.out[0].begin() + duck * kBlock,
                      [](float v) { return near(v, 0.75); }));
    CHECK(near(live.out[0].back(), 0.5 * amplitude(-6'000) + 0.25));
}

// ---- decision 4: a stop followed by a locate -----------------------------------------

TEST_CASE("A Latch pass stopped and then located before the next callback is closed: the next play captures nothing",
          "[playback][automation][write_pass][latch]") {
    Dc f;
    Live live(f.session);
    live.pump(8);
    live.engine.arm({target("track:t1", "gain")}, PassMode::latch, false, "tester");
    const std::size_t before = f.revisions();
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", -6'000);
    live.pump(4);
    (void)live.engine.endGesture("t1", kGain, "tester", "t");
    live.pump(4);
    live.engine.transport().stop();
    live.engine.transport().locate(0);
    live.engine.butler().runOnce();
    live.engine.tick();  // the locate reaches the driver before the next callback
    live.pump(4);
    CHECK(f.revisions() == before + 1);
    live.engine.transport().play();
    live.pump(10);
    live.engine.transport().stop();
    live.pump(4);
    CHECK(f.revisions() == before + 1);
    CHECK(live.engine.takeEndedPasses().size() == 1);
}

TEST_CASE("A Latch pass stopped, located and played again before the next callback writes nothing more",
          "[playback][automation][write_pass][latch]") {
    Dc f;
    Live live(f.session);
    live.pump(8);
    live.engine.arm({target("track:t1", "gain")}, PassMode::latch, false, "tester");
    const std::size_t before = f.revisions();
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", -6'000);
    live.pump(4);
    (void)live.engine.endGesture("t1", kGain, "tester", "t");
    live.pump(4);
    live.engine.transport().stop();
    live.engine.transport().locate(0);
    live.engine.transport().play();
    live.engine.butler().runOnce();
    live.engine.tick();
    live.pump(10);
    live.engine.transport().stop();
    live.pump(4);
    CHECK(f.revisions() == before + 1);
}

TEST_CASE("A rolling locate ends a Latch pass and the next one starts with the held value",
          "[playback][automation][write_pass][latch]") {
    Dc f;
    Live live(f.session);
    live.pump(8);
    live.engine.arm({target("track:t1", "gain")}, PassMode::latch, false, "tester");
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", -6'000);
    live.pump(4);
    (void)live.engine.endGesture("t1", kGain, "tester", "t");
    pumpUntil(live, [&] { return live.engine.driver().playhead() >= kSecond; });
    live.engine.transport().locate(0);
    pumpUntil(live, [&] { return live.engine.driver().playhead() < kSecond / 2; });
    live.pump(6);
    live.engine.transport().stop();
    live.pump(4);
    const auto passes = f.passes();
    REQUIRE(passes.size() == 2);
    CHECK(passPoints(*passes[1]).front() == model::AutomationPoint{0, -6'000});
}

// ---- decision 6: a target removed while its pass runs ---------------------------------

TEST_CASE("A track removed during a Trim pass: nothing is committed, the pass is reported, undo restores the track",
          "[playback][automation][write_pass][removed]") {
    Dc f({0.5f, 0.25f});
    f.exec(addLane("aut_1", "track:t1", "gain", kLaneAtMinus6));
    const Document whole = f.doc();
    Live live(f.session);
    live.pump(8);
    live.engine.arm({target("track:t1", "gain")}, PassMode::touch, true, "tester");
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", -3'000);
    live.pump(4);
    f.exec(R"({"op":"track.remove","trackId":"t1"})");
    live.engine.update(f.doc());
    const std::size_t after = f.revisions();
    CHECK(live.engine.armState().empty());
    REQUIRE_NOTHROW(live.pump(10));
    const std::vector<PassEnded> ended = live.engine.takeEndedPasses();
    REQUIRE(ended.size() == 1);
    CHECK(ended[0].trim);
    CHECK_FALSE(ended[0].revision.has_value());
    CHECK(ended[0].error == "not_found");
    CHECK(ended[0].laneId == command::passLaneId(f.doc(), {"track:t1", "gain"}));
    CHECK(f.revisions() == after);
    live.engine.cancelGesture("t1", kGain);

    f.session.undo("test", "t");
    live.engine.update(f.doc());
    live.pump(12);
    CHECK(f.doc().documentHash() == whole.documentHash());
    CHECK(live.engine.armState().empty());
    CHECK(f.revisions() == after + 1);
    // Neither the override nor the difference came back with the track.
    CHECK(near(live.out[0].back(), 0.5 * amplitude(-6'000) + 0.25));
}

TEST_CASE("A send removed during a Write pass: nothing is committed and the pass is reported not_found",
          "[playback][automation][write_pass][removed]") {
    Fixture f;
    withBus(f);
    Live live(f.session);
    live.pump(6);
    live.engine.arm({target("send:snd_a", "level")}, PassMode::write, false, "tester");
    live.pump(4);
    f.exec(R"({"op":"send.remove","sendId":"snd_a"})");
    live.engine.update(f.doc());
    const std::size_t after = revisionCount(f);
    live.pump(10);
    const std::vector<PassEnded> ended = live.engine.takeEndedPasses();
    REQUIRE(ended.size() == 1);
    CHECK(ended[0].error == "not_found");
    CHECK_FALSE(ended[0].revision.has_value());
    CHECK(revisionCount(f) == after);
    CHECK(live.engine.armState().empty());
}

TEST_CASE("A commit that fails outside the command is reported and the engine goes on",
          "[playback][automation][write_pass][removed]") {
    Dc f;
    Live live(f.session);
    live.pump(8);
    live.engine.arm({target("track:t1", "gain")}, PassMode::touch, false, "tester");
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", -6'000);
    live.pump(4);
    f.session.setHeadGuard([](const auto&...) { throw std::runtime_error("the journal could not be written"); });
    (void)live.engine.endGesture("t1", kGain, "tester", "t");
    std::vector<PassEnded> ended;
    REQUIRE_NOTHROW(ended = pumpUntilEnded(live));
    f.session.setHeadGuard({});
    REQUIRE(ended.size() == 1);
    CHECK(ended[0].error == "internal_error");
    CHECK_FALSE(ended[0].revision.has_value());
    live.pump(4);
    CHECK(near(live.out[0].back(), 1.0));  // the override went with it
}

// ---- values around a pass ---------------------------------------------------------------

TEST_CASE("A fader moved while stopped replaces the value a Write pass held",
          "[playback][automation][write_pass][values]") {
    Dc f({0.5f, 0.25f});
    Live live(f.session);
    live.pump(8);
    live.engine.arm({target("track:t1", "gain")}, PassMode::write, false, "tester");
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", -3'000);
    live.pump(4);
    (void)live.engine.endGesture("t1", kGain, "tester", "t");
    live.pump(2);
    live.engine.transport().stop();
    live.pump(6);
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", -1'000);
    const command::Revision* moved = live.engine.endGesture("t1", kGain, "tester", "t");
    REQUIRE(moved != nullptr);
    live.engine.update(f.doc());
    live.pump(2);
    f.exec(addTrack("t3"));  // structural: every held value is sent again
    live.engine.update(f.doc());
    live.pump(6);
    live.engine.transport().play();
    live.pump(6);
    live.engine.transport().stop();
    live.pump(4);
    REQUIRE(f.passes().size() == 2);
    CHECK(passPoints(*f.passes()[1]).front().value == -1'000);
}

TEST_CASE("A target disarmed during a trimmed gesture: the gesture still ends on the fader's value",
          "[playback][automation][write_pass][values]") {
    Dc f;
    f.exec(R"({"op":"track.set_gain","trackId":"t1","gainMilliDb":-6000})");
    f.exec(addLane("aut_1", "track:t1", "gain", kLaneAtMinus6));
    Live live(f.session);
    live.pump(8);
    live.engine.arm({target("track:t1", "gain")}, PassMode::touch, true, "tester");
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", -9'000);
    live.pump(4);
    live.engine.arm({target("track:t1", "gain")}, PassMode::off, false, "tester");
    live.engine.updateGesture("t1", kGain, -9'000, 0);  // still moving: not a difference any more
    live.pump(6);
    bool writing = true;
    const command::Revision* plain = live.engine.endGesture("t1", kGain, "tester", "t", &writing);
    CHECK_FALSE(writing);
    REQUIRE(plain != nullptr);
    CHECK(plain->commands.at(0).op() == "track.set_gain");
    CHECK(plain->document.track("t1")->gain.milliDb == -9'000);
    REQUIRE(f.passes().size() == 1);
    CHECK(passPoints(*f.passes()[0]).back().value == -9'000);  // -6000 - 3000
}

TEST_CASE("Re-arming with trim during an untrimmed gesture leaves the first pass's values alone",
          "[playback][automation][write_pass][values]") {
    Dc f;
    f.exec(addLane("aut_1", "track:t1", "gain", kLaneAtMinus6));
    Live live(f.session);
    live.pump(8);
    live.engine.arm({target("track:t1", "gain")}, PassMode::touch, false, "tester");
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", -4'000);
    live.pump(4);
    live.engine.arm({target("track:t1", "gain")}, PassMode::touch, true, "tester");
    live.pump(8);
    (void)live.engine.endGesture("t1", kGain, "tester", "t");
    live.pump(6);
    const auto passes = f.passes();
    REQUIRE(passes.size() == 2);
    for (const model::AutomationPoint& point : passPoints(*passes[0])) {
        CHECK(point.value == -4'000);
    }
    CHECK(passes[0]->commands[0].json.find("trim") == nullptr);
    CHECK(passes[1]->commands[0].json.find("trim") != nullptr);
}

TEST_CASE("A gesture that ends and restarts within a tick keeps its tail", "[playback][automation][write_pass][values]") {
    Dc f;
    Live live(f.session);
    live.pump(8);
    live.engine.arm({target("track:t1", "gain")}, PassMode::touch, false, "tester");
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", -3'000);
    live.pump(4);
    live.engine.updateGesture("t1", kGain, -4'000, 0);
    (void)live.engine.endGesture("t1", kGain, "tester", "t");
    live.engine.beginGesture("t1", kGain);
    live.engine.updateGesture("t1", kGain, -9'000, 0);
    live.pump(4);
    (void)live.engine.endGesture("t1", kGain, "tester", "t");
    live.pump(6);
    const auto passes = f.passes();
    REQUIRE(passes.size() == 2);
    CHECK(passPoints(*passes[0]).back().value == -4'000);
    CHECK(passPoints(*passes[1]).back().value == -9'000);
}

TEST_CASE("Another client's fader change is not a Trim difference", "[playback][automation][write_pass][values]") {
    Dc f;
    f.exec(addLane("aut_1", "track:t1", "gain", kLaneAtMinus6));
    Live live(f.session);
    live.pump(8);
    live.engine.arm({target("track:t1", "gain")}, PassMode::touch, true, "tester");
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", -3'000);
    live.pump(4);
    f.exec(R"({"op":"track.set_gain","trackId":"t1","gainMilliDb":-20000})");
    live.engine.update(f.doc());
    live.pump(4);
    CHECK(near(live.out[0].back(), amplitude(-9'000)));
    (void)live.engine.endGesture("t1", kGain, "tester", "t");
    REQUIRE(pumpUntilEnded(live).size() == 1);
    for (const model::AutomationPoint& point : passPoints(*f.passes()[0])) {
        CHECK(point.value == -9'000);
    }
}

TEST_CASE("A target with no node yet does not hold up the passes of the others",
          "[playback][automation][write_pass][values]") {
    Dc f({0.5f, 0.25f});
    Live live(f.session);
    live.pump(8);
    f.exec(addTrack("t9"));
    live.engine.update(f.doc());
    live.engine.arm({target("track:t9", "gain")}, PassMode::write, false, "tester");
    live.engine.arm({target("track:t1", "gain")}, PassMode::write, false, "tester");
    // Undone before a graph with it is published.
    f.session.undo("test", "t");
    live.engine.update(f.doc());
    live.pump(10);
    live.engine.transport().stop();
    live.pump(4);
    REQUIRE(f.passes().size() == 1);
    CHECK(field(*f.passes()[0], "target").find("ref")->asString() == "track:t1");
    CHECK(live.engine.dispatcher().pendingPassCommands() == 0);
    CHECK(live.engine.dispatcher().pendingCount() == 0);
}

// ---- recompiles and a lost device during a pass -------------------------------------------

TEST_CASE("A structural recompile during a pass neither ends nor splits it",
          "[playback][automation][write_pass][recompile]") {
    for (const bool trim : {false, true}) {
        INFO("trim " << trim);
        Dc f({0.5f, 0.25f});
        f.exec(addLane("aut_1", "track:t1", "gain", kLaneAtMinus6));
        Live live(f.session);
        live.pump(8);
        live.engine.arm({target("track:t1", "gain")}, PassMode::touch, trim, "tester");
        live.engine.beginGesture("t1", kGain);
        set(live, "t1", -3'000);
        live.pump(6);
        const std::size_t compiles = live.engine.compileCount();
        f.exec(addTrack("t3"));
        live.engine.update(f.doc());
        live.pump(10);
        CHECK(live.engine.compileCount() == compiles + 1);
        CHECK(near(live.out[0].back(), 0.5 * amplitude(trim ? -9'000 : -3'000) + 0.25));
        (void)live.engine.endGesture("t1", kGain, "tester", "t");
        REQUIRE(pumpUntilEnded(live).size() == 1);
        REQUIRE(f.passes().size() == 1);
        for (const model::AutomationPoint& point : passPoints(*f.passes()[0])) {
            CHECK(point.value == (trim ? -9'000 : -3'000));
        }
    }
}

TEST_CASE("A device lost during a pass commits it; a gesture ended afterwards commits on its own",
          "[playback][automation][write_pass][device]") {
    Dc f;
    Live live(f.session);
    live.pump(8);
    live.engine.arm({target("track:t1", "gain")}, PassMode::touch, false, "tester");
    const std::size_t before = f.revisions();
    live.engine.beginGesture("t1", kGain);
    set(live, "t1", -3'000);
    live.pump(4);
    live.engine.updateGesture("t1", kGain, -5'000, 0);  // no callback hears it
    live.device.reportLost();
    live.engine.tick();
    REQUIRE(live.engine.driver().state() != realtime::DriverState::realtime);
    const std::vector<PassEnded> ended = live.engine.takeEndedPasses();
    REQUIRE(ended.size() == 1);
    CHECK(ended[0].revision.has_value());
    CHECK(passPoints(*f.passes()[0]).back().value == -5'000);
    CHECK(f.revisions() == before + 1);
    // The host has not stopped the transport yet.
    bool writing = true;
    const command::Revision* plain = live.engine.endGesture("t1", kGain, "tester", "t", &writing);
    CHECK_FALSE(writing);
    REQUIRE(plain != nullptr);
    CHECK(plain->document.track("t1")->gain.milliDb == -5'000);
}

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

#include "siann/rt/realtime_thread.hpp"
#include "support/live_rig.hpp"

// Structural edits while playing (architecture spec, revision 3.1,
// "Publishing and retiring graphs", "State migration"): the playback engine
// recompiles the latest document, reuses unchanged disk streams, prefills new
// ones from the playhead, publishes with duck-and-swap and destroys a stream
// only after its last graph retired and the butler released it.

using namespace live_rig;

TEST_CASE("Adding a track while playing swaps with duck-and-swap and then matches the offline render of the new "
          "document",
          "[playback][live]") {
    Fixture f;
    Live p(f.session);
    p.pump(40);
    const Document before = f.doc();
    const std::uint64_t epoch = p.engine.driver().liveEpoch();
    const std::size_t compiles = p.engine.compileCount();

    f.session.commit({cmd(addTrack("trk_c")), cmd(place("clp_c", "trk_c", "med_st", 2'000, 3'000, 40'000))}, "test",
                     "t");
    const auto allocations = rt::allocationViolations();
    p.engine.update(f.doc());
    p.pump(30);

    CHECK(p.engine.driver().liveEpoch() != epoch);
    CHECK(p.engine.compileCount() == compiles + 1);
    CHECK(p.engine.slots().count(playback::trackSlotKey("trk_c")) == 1);
    CHECK(p.engine.streamCount() == 3);
    const int duck = p.lastDuckBlock();
    REQUIRE(duck >= 40);
    const int n = p.blockCount();
    const auto oldReference = offline(before, f.bundle(), framesOf(p));
    const auto newReference = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, oldReference, 1, duck));
    CHECK(matches(p, newReference, duck + 2, n));

    // The duck block fades the old graph out; the rise block fades the new one in.
    // M2 ducks the whole mix, unaffected tracks included (spec, M2 interim note).
    bool withinEnvelope = true;
    for (int c = 0; c < 2; ++c) {
        for (int i = 0; i < kBlock; ++i) {
            const auto at = static_cast<std::size_t>(duck * kBlock + i);
            const float duckGain = static_cast<float>(kBlock - i) / static_cast<float>(kBlock);
            const float riseGain = 1.0f - static_cast<float>(kBlock - i) / static_cast<float>(kBlock);
            const auto& o = p.out[static_cast<std::size_t>(c)];
            const auto& oldRef = oldReference[static_cast<std::size_t>(c)];
            const auto& newRef = newReference[static_cast<std::size_t>(c)];
            withinEnvelope = withinEnvelope && std::abs(o[at]) <= std::abs(oldRef[at]) * duckGain + 1e-6f;
            withinEnvelope = withinEnvelope && std::abs(o[at + kBlock]) <= std::abs(newRef[at + kBlock]) * riseGain + 1e-6f;
        }
    }
    CHECK(withinEnvelope);
    CHECK(p.engine.underruns() == 0);
    CHECK(rt::allocationViolations() == allocations);
}

TEST_CASE("Removing a track destroys its stream only after retire and butler release", "[playback][live]") {
    Fixture f;
    Live p(f.session);
    p.pump(20);
    REQUIRE(p.engine.streamCount() == 2);

    f.exec(R"({"op":"track.remove","trackId":"trk_b"})");
    p.engine.update(f.doc());
    p.engine.tick();  // compiles; every stream is reused, so it publishes at once
    REQUIRE(p.engine.driver().transitionInFlight());
    p.device.pumpAll(1, p.out);  // the duck block; the swap lands at its end
    CHECK(p.engine.streamCount() == 2);

    p.engine.tick();  // the swap acknowledgement retires the old graph
    REQUIRE_FALSE(p.engine.driver().transitionInFlight());
    CHECK(p.engine.streamCount() == 2);  // removal requested, not yet released
    p.engine.butler().runOnce();          // the butler releases it
    CHECK(p.engine.streamCount() == 2);  // destroyed on the command thread's tick
    p.engine.tick();
    CHECK(p.engine.streamCount() == 1);
    CHECK(p.engine.streamFor("trk_b") == nullptr);

    p.pump(20);
    const auto reference = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, reference, 22, p.blockCount()));
    CHECK(p.engine.underruns() == 0);
}

TEST_CASE("A clip edit replaces only that track's stream", "[playback][live]") {
    Fixture f;
    Live p(f.session);
    p.pump(20);
    const realtime::DiskStream* streamA = p.engine.streamFor("trk_a");
    const realtime::DiskStream* streamB = p.engine.streamFor("trk_b");
    REQUIRE(streamA != nullptr);
    REQUIRE(streamB != nullptr);

    f.exec(R"({"op":"clip.move","clipId":"clp_b","position":{"domain":"audio","value":"9000"}})");
    p.engine.update(f.doc());
    p.pump(20);

    CHECK(p.engine.streamFor("trk_a") == streamA);
    CHECK(p.engine.streamFor("trk_b") != nullptr);
    CHECK(p.engine.streamFor("trk_b") != streamB);
    CHECK(p.engine.streamCount() == 2);
    const int duck = p.lastDuckBlock();
    REQUIRE(duck >= 20);
    const auto reference = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, reference, duck + 2, p.blockCount()));
    CHECK(p.engine.underruns() == 0);
}

TEST_CASE("Rapid successive edits coalesce: the next compile uses the latest document", "[playback][live]") {
    Fixture f;
    Live p(f.session);
    p.pump(20);
    const std::size_t compiles = p.engine.compileCount();
    const auto allocations = rt::allocationViolations();

    f.exec(R"({"op":"track.remove","trackId":"trk_b"})");
    p.engine.update(f.doc());
    p.engine.tick();
    REQUIRE(p.engine.driver().transitionInFlight());  // doc1 is on its way
    CHECK(p.engine.compileCount() == compiles + 1);

    f.exec(addTrack("trk_c", 1));
    p.engine.update(f.doc());  // doc2: never compiled
    f.exec(place("clp_c", "trk_c", "med_mono", 4'000, 0, 30'000));
    p.engine.update(f.doc());  // doc3
    p.pump(30);

    CHECK(p.engine.compileCount() == compiles + 2);
    CHECK(p.engine.slots().size() == 3);  // two faders and the master gain (m5b-engine-master)
    CHECK(p.engine.slots().count(playback::trackSlotKey("trk_c")) == 1);
    CHECK(p.engine.streamCount() == 2);
    CHECK_FALSE(p.engine.driver().transitionInFlight());
    const int duck = p.lastDuckBlock();
    REQUIRE(duck >= 21);
    const auto reference = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, reference, duck + 2, p.blockCount()));
    CHECK(p.engine.underruns() == 0);
    CHECK(rt::allocationViolations() == allocations);
}

TEST_CASE("A locate that lands between the compile and the publish reaches the new track's stream",
          "[playback][live][locate]") {
    Fixture f;
    Live p(f.session);
    p.pump(100);  // the playhead is well past the locate target
    constexpr std::int64_t kTarget = 2'000;

    f.session.commit({cmd(addTrack("trk_c")), cmd(place("clp_c", "trk_c", "med_st", 0, 3'000, 40'000))}, "test", "t");
    p.engine.update(f.doc());
    p.engine.tick();  // compiles from the playhead; the new stream is not prefilled yet
    REQUIRE_FALSE(p.engine.driver().transitionInFlight());

    // The butler takes the new stream and prepares the locate for every stream;
    // the locate then lands on the old graph before the new one is published.
    p.engine.butler().seek(2, kTarget);
    p.engine.butler().runOnce();
    REQUIRE(p.engine.butler().ready(2));
    REQUIRE(p.engine.driver().pushLocate(realtime::TransportCommand{2, kTarget}));
    const int locateBlock = p.blockCount();
    p.inFlightBefore.push_back(p.engine.driver().transitionInFlight());
    p.device.pumpAll(1, p.out);  // the old graph ducks; the jump lands at the block's end
    p.pump(30);                  // publishes, swaps and plays the new graph

    REQUIRE_FALSE(p.engine.driver().transitionInFlight());
    CHECK(p.engine.slots().count(playback::trackSlotKey("trk_c")) == 1);
    const int duck = p.lastDuckBlock();
    REQUIRE(duck > locateBlock);
    // From the block after the locate on, block b plays the timeline from
    // kTarget + (b - locateBlock - 1) blocks.
    const auto reference = offline(f.doc(), f.bundle(), kTarget + framesOf(p));
    bool inTime = true;
    for (int b = duck + 2; b < p.blockCount(); ++b) {
        const std::int64_t at = kTarget + static_cast<std::int64_t>(b - locateBlock - 1) * kBlock;
        for (int c = 0; c < 2; ++c) {
            const auto& o = p.out[static_cast<std::size_t>(c)];
            const auto& r = reference[static_cast<std::size_t>(c)];
            inTime = inTime && std::equal(o.begin() + static_cast<std::ptrdiff_t>(b) * kBlock,
                                          o.begin() + static_cast<std::ptrdiff_t>(b + 1) * kBlock,
                                          r.begin() + static_cast<std::ptrdiff_t>(at));
        }
    }
    CHECK(inTime);
    CHECK(p.engine.underruns() == 0);
}

// m5b-engine-monitoring: a monitoring mode change is structural. It goes through
// duck-and-swap (one new epoch, one transition), allocates nothing on the audio
// thread and leaves no step in the output; a fader edit afterwards still
// compiles nothing.
TEST_CASE("track.set_monitor while playing goes through the structural transition without a step",
          "[playback][live][monitor]") {
    Fixture f;
    Live p(f.session);
    p.pump(40);  // frames 10,240 on: no ramp of the test media wraps for a while
    const std::uint64_t epoch = p.engine.driver().liveEpoch();
    const std::size_t compiles = p.engine.compileCount();
    const std::size_t blocksBefore = p.inFlightBefore.size();

    // Input monitoring on trk_b: with no device input, the track's clips give way
    // to silence, which only the duck and rise keep from being a step.
    f.exec(R"({"op":"track.set_monitor","trackId":"trk_b","monitor":"input"})");
    const auto allocations = rt::allocationViolations();
    p.engine.update(f.doc());
    p.pump(6);
    CHECK(p.engine.compileCount() == compiles + 1);
    CHECK(p.engine.driver().liveEpoch() == epoch + 1);
    CHECK(std::count(p.inFlightBefore.begin() + static_cast<std::ptrdiff_t>(blocksBefore), p.inFlightBefore.end(),
                     true) >= 1);
    CHECK_FALSE(p.engine.driver().transitionInFlight());
    CHECK(rt::allocationViolations() == allocations);
    float step = 0.0f;
    for (int c = 0; c < 2; ++c) {
        const auto& o = p.out[static_cast<std::size_t>(c)];
        for (std::size_t i = 40 * kBlock + 1; i < o.size(); ++i) {
            step = std::max(step, std::abs(o[i] - o[i - 1]));
        }
    }
    INFO("largest step " << step);
    CHECK(step < 0.01f);  // the media's own steps here are ~1e-4, a cut would be ~0.5

    // A fader edit on the monitored track compiles nothing.
    f.exec(R"({"op":"track.set_gain","trackId":"trk_b","gainMilliDb":-6000})");
    p.engine.update(f.doc());
    p.pump(2);
    CHECK(p.engine.compileCount() == compiles + 1);

    // Auto, unarmed and playing: the clips again, as the offline render (which
    // ignores monitor) has them.
    f.exec(R"({"op":"track.set_monitor","trackId":"trk_b","monitor":"auto"})");
    p.engine.update(f.doc());
    p.pump(6);
    CHECK(p.engine.compileCount() == compiles + 2);
    const auto reference = offline(f.doc(), f.bundle(), framesOf(p));
    const int duck = p.lastDuckBlock();
    REQUIRE(duck > 40);
    CHECK(matches(p, reference, duck + 2, p.blockCount()));
    CHECK(p.engine.underruns() == 0);
}

TEST_CASE("An edit that only changes fader parameters does not recompile", "[playback][live]") {
    Fixture f;
    Live p(f.session);
    p.pump(10);
    const std::size_t compiles = p.engine.compileCount();
    const std::uint64_t epoch = p.engine.driver().liveEpoch();

    f.session.commit({cmd(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-6000})"),
                      cmd(R"({"op":"track.set_pan","trackId":"trk_b","pan":-3000})")},
                     "test", "t");
    p.engine.update(f.doc());
    p.pump(12);

    CHECK(p.engine.compileCount() == compiles);
    CHECK(p.engine.driver().liveEpoch() == epoch);
    CHECK(p.inFlightBefore == std::vector<bool>(p.inFlightBefore.size(), false));
    // Block 10 was rendered before the dispatcher's tick; block 11 on carries the edit.
    const auto reference = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, reference, 11, p.blockCount()));
    CHECK(p.engine.underruns() == 0);
}

// m5b-engine-track-notes: notes are text, not sound, so writing or clearing them
// during playback neither compiles a graph nor changes what is heard.
TEST_CASE("A notes edit during playback does not recompile and sets no parameter", "[playback][live][notes]") {
    Fixture f;
    Live p(f.session);
    p.pump(10);
    const std::size_t compiles = p.engine.compileCount();
    const std::uint64_t epoch = p.engine.driver().liveEpoch();

    f.session.commit({cmd(R"({"op":"track.set_notes","trackId":"trk_a","notes":"double the chorus\nkeep breaths"})")},
                     "test", "t");
    p.engine.update(f.doc());
    p.pump(4);
    f.session.commit({cmd(R"({"op":"track.set_notes","trackId":"trk_a","notes":""})")}, "test", "t");
    p.engine.update(f.doc());
    p.pump(4);

    CHECK(p.engine.compileCount() == compiles);
    CHECK(p.engine.driver().liveEpoch() == epoch);
    CHECK(p.inFlightBefore == std::vector<bool>(p.inFlightBefore.size(), false));
    // The output is the offline render of the document after the start's rise
    // (block 0), before and after both edits alike: no duck, no new sound.
    const auto reference = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, reference, 1, p.blockCount()));
    CHECK(p.engine.underruns() == 0);
}

// m6b-clip-lane: a take lane is not sound, so a lane edit during playback neither
// compiles a graph nor changes a sample, also together with a fader edit. A clip
// edit that is sound still recompiles.
TEST_CASE("A lane edit during playback does not recompile and changes no sample", "[playback][live][lane]") {
    Fixture f;
    f.exec(place("clp_a2", "trk_a", "med_st", 1'000, 7'000, 40'000));  // overlaps clp_a
    Live p(f.session);
    p.pump(10);
    const std::size_t compiles = p.engine.compileCount();
    const std::uint64_t epoch = p.engine.driver().liveEpoch();
    const realtime::DiskStream* streamA = p.engine.streamFor("trk_a");
    const Document original = f.doc();

    f.session.commit({cmd(R"({"op":"clip.set_lane","clipId":"clp_a","lane":1})"),
                      cmd(R"({"op":"clip.set_lane","clipId":"clp_a2","lane":2})")},
                     "test", "t");
    p.engine.update(f.doc());
    p.pump(10);
    f.exec(R"({"op":"clip.set_lane","clipId":"clp_a","lane":0})");
    p.engine.update(f.doc());
    p.pump(10);

    CHECK(f.doc().documentHash() != original.documentHash());
    CHECK(p.engine.compileCount() == compiles);
    CHECK(p.engine.driver().liveEpoch() == epoch);
    CHECK(p.engine.streamFor("trk_a") == streamA);
    CHECK(p.inFlightBefore == std::vector<bool>(p.inFlightBefore.size(), false));
    // After the start's rise (block 0) the output is the offline render of the
    // document, before and after the edits alike.
    const auto reference = offline(original, f.bundle(), framesOf(p));
    CHECK(offline(f.doc(), f.bundle(), framesOf(p)) == reference);
    CHECK(matches(p, reference, 1, p.blockCount()));
    CHECK(p.engine.underruns() == 0);

    // A lane with a track fader in one revision is a fader edit only.
    f.session.commit({cmd(R"({"op":"clip.set_lane","clipId":"clp_a2","lane":4})"),
                      cmd(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-3000})")},
                     "test", "t");
    p.engine.update(f.doc());
    p.pump(10);
    CHECK(p.engine.compileCount() == compiles);

    // A lane with a gain of the same clip is a clip edit that is heard.
    f.session.commit({cmd(R"({"op":"clip.set_lane","clipId":"clp_a","lane":3})"),
                      cmd(R"({"op":"clip.set_gain","clipId":"clp_a","gainMilliDb":-6000})")},
                     "test", "t");
    p.engine.update(f.doc());
    p.pump(10);
    CHECK(p.engine.compileCount() == compiles + 1);
}

// m5b-engine-clip-fades: the fades are part of the stream key, so a fade-only
// edit replaces the track's stream and the heard sound follows the new fade.
TEST_CASE("A fade-only edit replaces the track's stream and the output follows the fade", "[playback][live][fades]") {
    Fixture f;
    Live p(f.session);
    p.pump(20);
    const realtime::DiskStream* streamA = p.engine.streamFor("trk_a");
    const realtime::DiskStream* streamB = p.engine.streamFor("trk_b");
    const std::size_t compiles = p.engine.compileCount();
    const auto before = offline(f.doc(), f.bundle(), 60 * kBlock);

    // clp_a spans 0..50000: a fade out over its last 40000 frames covers every
    // frame the next blocks play.
    f.exec(R"({"op":"clip.set_fade","clipId":"clp_a","fadeOut":{"length":"40000","curve":"equal_power"}})");
    p.engine.update(f.doc());
    p.pump(40);

    CHECK(p.engine.compileCount() == compiles + 1);
    CHECK(p.engine.streamFor("trk_b") == streamB);
    CHECK(p.engine.streamFor("trk_a") != nullptr);
    CHECK(p.engine.streamFor("trk_a") != streamA);
    const int duck = p.lastDuckBlock();
    REQUIRE(duck >= 20);
    const auto reference = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, reference, duck + 2, p.blockCount()));
    CHECK_FALSE(matches(p, before, duck + 2, p.blockCount()));
    CHECK(p.engine.underruns() == 0);
}

// m6a-engine-clip-mute: a muted clip is left out of the stream, so its key
// changes and the track's stream is rebuilt through duck-and-swap. The
// transport keeps rolling: no stop, no locate.
TEST_CASE("Muting a clip during playback replaces the track's stream without a stop; unmuting restores it",
          "[playback][live][mute]") {
    Fixture f;
    Live p(f.session);
    p.pump(20);
    const realtime::DiskStream* streamA = p.engine.streamFor("trk_a");
    const realtime::DiskStream* streamB = p.engine.streamFor("trk_b");
    const std::size_t compiles = p.engine.compileCount();
    const Document original = f.doc();
    REQUIRE(p.engine.driver().playing());
    const std::int64_t playhead = p.engine.driver().playhead();

    f.exec(R"({"op":"clip.set_mute","clipId":"clp_a","muted":true})");
    p.engine.update(f.doc());
    p.pump(30);

    // The transport kept rolling through the swap, the playhead continuous.
    CHECK(p.engine.driver().playing());
    CHECK(p.engine.driver().playhead() == playhead + 30 * kBlock);
    CHECK(p.engine.compileCount() == compiles + 1);
    CHECK(p.engine.streamFor("trk_b") == streamB);
    CHECK(p.engine.streamFor("trk_a") != nullptr);
    CHECK(p.engine.streamFor("trk_a") != streamA);
    const int duck = p.lastDuckBlock();
    REQUIRE(duck >= 20);
    // After the swap the output nulls against the muted offline render.
    const auto muted = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, muted, duck + 2, p.blockCount()));
    const auto unmutedRender = offline(original, f.bundle(), framesOf(p));
    CHECK_FALSE(matches(p, unmutedRender, duck + 2, p.blockCount()));

    // Unmuting swaps again, and the output nulls against the original render.
    const int mutedUntil = p.blockCount();
    f.exec(R"({"op":"clip.set_mute","clipId":"clp_a","muted":false})");
    p.engine.update(f.doc());
    p.pump(30);
    CHECK(p.engine.driver().playing());
    CHECK(p.engine.driver().playhead() == playhead + 60 * kBlock);
    CHECK(p.engine.compileCount() == compiles + 2);
    const int duck2 = p.lastDuckBlock();
    REQUIRE(duck2 >= mutedUntil);
    CHECK(f.doc().documentHash() == original.documentHash());
    const auto restored = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, restored, duck2 + 2, p.blockCount()));
    CHECK(p.engine.underruns() == 0);
}

// m5b-engine-markers: markers are not part of any graph, so a marker revision
// during playback publishes no new graph and changes no output.
TEST_CASE("A marker revision during playback publishes no new graph", "[playback][live][markers]") {
    Fixture f;
    Live p(f.session);
    p.pump(10);
    const std::size_t compiles = p.engine.compileCount();
    const std::uint64_t epoch = p.engine.driver().liveEpoch();

    f.session.commit({cmd(R"({"op":"marker.add","markerId":"mk_1","position":"0","name":"Intro"})"),
                      cmd(R"({"op":"marker.add","markerId":"mk_2","position":"4800","length":"9600"})")},
                     "test", "t");
    p.engine.update(f.doc());
    p.pump(4);
    f.session.commit({cmd(R"({"op":"marker.move","markerId":"mk_2","position":"100","length":"50"})")}, "test", "t");
    p.engine.update(f.doc());
    p.pump(4);
    f.session.commit({cmd(R"({"op":"marker.remove","markerId":"mk_1"})")}, "test", "t");
    p.engine.update(f.doc());
    p.pump(4);

    CHECK(p.engine.compileCount() == compiles);
    CHECK(p.engine.driver().liveEpoch() == epoch);
    CHECK(p.inFlightBefore == std::vector<bool>(p.inFlightBefore.size(), false));
    const auto reference = offline(f.doc(), f.bundle(), framesOf(p));
    // Every block from the first marker edit on is the offline render.
    CHECK(matches(p, reference, 10, p.blockCount()));
    CHECK(p.engine.underruns() == 0);
}

// m6c-engine-master-channel: the master's mute is the kMute parameter of its
// fader (master:master), so muting and unmuting while playing set a parameter
// and compile nothing. The master meter, after the fader, reads silence; the
// track meters before it keep running.
TEST_CASE("A master.set_mute revision during playback is a parameter set and only the master meter falls silent",
          "[playback][live][master]") {
    Fixture f;
    Live p(f.session);
    p.pump(10);
    const std::size_t compiles = p.engine.compileCount();
    const std::uint64_t epoch = p.engine.driver().liveEpoch();

    f.exec(R"({"op":"master.set_mute","muted":true})");
    REQUIRE(f.doc().master() != nullptr);
    p.engine.update(f.doc());
    p.pump(12);
    CHECK(p.engine.compileCount() == compiles);
    CHECK(p.engine.driver().liveEpoch() == epoch);
    CHECK(p.inFlightBefore == std::vector<bool>(p.inFlightBefore.size(), false));
    // After the mute's ramp the device output is silent, as the offline render is.
    const auto muted = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, muted, 13, p.blockCount()));
    CHECK(std::all_of(p.out[0].begin() + 13 * kBlock, p.out[0].end(), [](float s) { return s == 0.0f; }));
    const auto master = p.engine.dispatcher().meter(playback::masterMeterKey());
    const auto track = p.engine.dispatcher().meter("track:trk_a");
    REQUIRE(master.has_value());
    REQUIRE(track.has_value());
    CHECK(master->reading.peak[0] == 0.0f);
    CHECK(master->reading.peak[1] == 0.0f);
    CHECK(track->reading.peak[0] > 0.0f);

    // Unmuting at the defaults removes the entity: a parameter set back to the old sound.
    f.exec(R"({"op":"master.set_mute","muted":false})");
    REQUIRE(f.doc().master() == nullptr);
    p.engine.update(f.doc());
    p.pump(12);
    CHECK(p.engine.compileCount() == compiles);
    CHECK(p.engine.driver().liveEpoch() == epoch);
    const auto reference = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, reference, 25, p.blockCount()));
    CHECK(p.engine.underruns() == 0);
}

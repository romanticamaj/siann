#include <catch2/catch_test_macros.hpp>

#include <cmath>
#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <vector>

#include "siann/graph/nodes.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/playback/audition.hpp"
#include "siann/rt/realtime_thread.hpp"
#include "support/live_rig.hpp"

// Proposal audition (architecture spec, "Proposal audition (A/B)" and
// "Publishing and retiring graphs", decisions of 2026-11-05): hearing a
// proposal branch is an ordinary structural transition with duck-and-swap,
// only the live graph exists, and a switch over the memory or CPU budget is
// refused with a reason before anything is allocated.

using namespace live_rig;
using playback::AuditionError;
using playback::Auditioner;

namespace {

// The duck block fades the old graph out and the rise block fades the new one
// in (M2 ducks the whole mix, see the M2 interim note).
bool withinDuckEnvelope(const Live& p, const std::vector<std::vector<float>>& oldRef,
                        const std::vector<std::vector<float>>& newRef, int duck) {
    for (int c = 0; c < 2; ++c) {
        for (int i = 0; i < kBlock; ++i) {
            const auto at = static_cast<std::size_t>(duck * kBlock + i);
            const float duckGain = static_cast<float>(kBlock - i) / static_cast<float>(kBlock);
            const float riseGain = 1.0f - duckGain;
            const auto& o = p.out[static_cast<std::size_t>(c)];
            if (std::abs(o[at]) > std::abs(oldRef[static_cast<std::size_t>(c)][at]) * duckGain + 1e-6f ||
                std::abs(o[at + kBlock]) >
                    std::abs(newRef[static_cast<std::size_t>(c)][at + kBlock]) * riseGain + 1e-6f) {
                return false;
            }
        }
    }
    return true;
}

// A proposal that adds trk_c with a stereo clip.
command::BranchId proposeTrackC(Fixture& f) {
    const command::BranchId b = f.session.branch(f.session.history().head().envelope.id);
    f.session.commitOn(b, {cmd(addTrack("trk_c")), cmd(place("clp_c", "trk_c", "med_st", 2'000, 3'000, 40'000))},
                       "agent", "t");
    return b;
}

const Document& branchDoc(Fixture& f, const command::BranchId& b) {
    return f.session.history().branchHead(b).document;
}

std::string auditionCode(const std::function<void()>& action) {
    try {
        action();
    } catch (const AuditionError& error) {
        return error.code();
    }
    return "no error";
}

}  // namespace

TEST_CASE("Auditioning a proposal switches the live graph with duck-and-swap and plays the branch document",
          "[playback][audition]") {
    Fixture f;
    Live p(f.session);
    p.pump(40);
    const Document mainDoc = f.doc();
    const command::BranchId b = proposeTrackC(f);
    const std::uint64_t epoch = p.engine.driver().liveEpoch();
    const std::size_t compiles = p.engine.compileCount();
    Auditioner a(p.engine, f.session);
    CHECK_FALSE(a.heard().has_value());

    const auto allocations = rt::allocationViolations();
    a.audition(b);
    p.pump(30);

    CHECK(a.heard() == std::optional<command::BranchId>{b});
    CHECK(p.engine.driver().liveEpoch() != epoch);
    CHECK(p.engine.compileCount() == compiles + 1);
    CHECK(p.engine.slots().count(playback::trackSlotKey("trk_c")) == 1);
    CHECK(f.doc().documentHash() == mainDoc.documentHash());  // main is untouched
    const int duck = p.lastDuckBlock();
    REQUIRE(duck >= 40);
    const auto mainRef = offline(mainDoc, f.bundle(), framesOf(p));
    const auto branchRef = offline(branchDoc(f, b), f.bundle(), framesOf(p));
    CHECK(matches(p, mainRef, 1, duck));
    CHECK(matches(p, branchRef, duck + 2, p.blockCount()));
    CHECK(withinDuckEnvelope(p, mainRef, branchRef, duck));
    CHECK(p.engine.underruns() == 0);
    CHECK(rt::allocationViolations() == allocations);
}

TEST_CASE("Switching back to main is another duck-and-swap and only the live graph exists", "[playback][audition]") {
    Fixture f;
    Live p(f.session);
    p.pump(20);
    const Document mainDoc = f.doc();
    const std::size_t mainStreams = p.engine.streamCount();
    const command::BranchId b = proposeTrackC(f);
    Auditioner a(p.engine, f.session);
    a.audition(b);
    p.pump(30);
    const int firstDuck = p.lastDuckBlock();
    REQUIRE(p.engine.streamCount() == mainStreams + 1);
    CHECK(p.engine.driver().ownedGraphs() == 1);
    const std::size_t compiles = p.engine.compileCount();
    const auto allocations = rt::allocationViolations();

    a.hear(Auditioner::Side::main);
    p.pump(30);

    CHECK_FALSE(a.heard().has_value());
    CHECK(p.engine.compileCount() == compiles + 1);
    const int duck = p.lastDuckBlock();
    REQUIRE(duck > firstDuck + 1);
    const auto mainRef = offline(mainDoc, f.bundle(), framesOf(p));
    const auto branchRef = offline(branchDoc(f, b), f.bundle(), framesOf(p));
    CHECK(matches(p, branchRef, firstDuck + 2, duck));
    CHECK(matches(p, mainRef, duck + 2, p.blockCount()));
    CHECK(withinDuckEnvelope(p, branchRef, mainRef, duck));
    // No cached branch graph or streams: one graph, main's streams only.
    CHECK(p.engine.driver().ownedGraphs() == 1);
    CHECK_FALSE(p.engine.driver().transitionInFlight());
    CHECK(p.engine.streamCount() == mainStreams);
    CHECK(p.engine.streamFor("trk_c") == nullptr);
    CHECK(p.engine.underruns() == 0);
    CHECK(rt::allocationViolations() == allocations);
    // The branch keeps only its document.
    CHECK(f.session.history().branches() == std::vector<command::BranchId>{b});
}

TEST_CASE("Auditioning another proposal replaces the one heard", "[playback][audition]") {
    Fixture f;
    Live p(f.session);
    p.pump(20);
    const command::BranchId b1 = proposeTrackC(f);
    const command::BranchId b2 = f.session.branch(f.session.history().head().envelope.id);
    f.session.commitOn(b2, {cmd(R"({"op":"track.remove","trackId":"trk_b"})")}, "agent", "t");
    Auditioner a(p.engine, f.session);

    a.audition(b1);
    p.pump(30);
    REQUIRE(p.engine.streamCount() == 3);
    a.audition(b2);
    p.pump(30);

    CHECK(a.heard() == std::optional<command::BranchId>{b2});
    const int duck = p.lastDuckBlock();
    const auto ref = offline(branchDoc(f, b2), f.bundle(), framesOf(p));
    CHECK(matches(p, ref, duck + 2, p.blockCount()));
    CHECK(p.engine.streamCount() == 1);
    CHECK(p.engine.streamFor("trk_c") == nullptr);
    CHECK(p.engine.streamFor("trk_b") == nullptr);
    CHECK(p.engine.driver().ownedGraphs() == 1);
    CHECK(p.engine.underruns() == 0);

    CHECK(auditionCode([&] { a.audition("p9"); }) == "audition_not_found");
    CHECK(a.heard() == std::optional<command::BranchId>{b2});
}

TEST_CASE("A memory budget refusal returns a reason and changes nothing", "[playback][audition][budget]") {
    Fixture f;
    PlaybackOptions options = testOptions();
    options.auditionBudget.maxBytes = 1'000;  // one new stereo stream needs 2 x 8,192 x 2 x 4 bytes
    Live p(f.session, options);
    p.pump(20);
    const command::BranchId b = proposeTrackC(f);
    Auditioner a(p.engine, f.session);

    const playback::AuditionCost cost = p.engine.estimateCost(branchDoc(f, b));
    CHECK(cost.bytes == 2u * 8'192u * 2u * sizeof(float));  // two ring slots of 8,192 stereo frames
    CHECK(p.engine.estimateCost(f.doc()).bytes == 0);  // every live stream is reused

    const std::uint64_t epoch = p.engine.driver().liveEpoch();
    const std::size_t compiles = p.engine.compileCount();
    const std::size_t streams = p.engine.streamCount();
    try {
        a.audition(b);
        FAIL("expected audition_budget_exceeded");
    } catch (const AuditionError& error) {
        CHECK(error.code() == "audition_budget_exceeded");
        const std::string reason = error.what();
        CHECK(reason.find("131072 bytes") != std::string::npos);
        CHECK(reason.find("1000") != std::string::npos);
    }
    CHECK(p.engine.streamCount() == streams);  // the estimate allocates no stream
    p.pump(10);
    CHECK_FALSE(a.heard().has_value());
    CHECK(p.engine.driver().liveEpoch() == epoch);
    CHECK(p.engine.compileCount() == compiles);
    CHECK(p.engine.streamCount() == streams);
    CHECK(p.inFlightBefore == std::vector<bool>(p.inFlightBefore.size(), false));

    SECTION("a proposal that needs no new stream fits") {
        const command::BranchId faders = f.session.branch(f.session.history().head().envelope.id);
        f.session.commitOn(faders, {cmd(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-6000})")}, "agent",
                           "t");
        a.audition(faders);
        p.pump(4);
        CHECK(a.heard() == std::optional<command::BranchId>{faders});
        const auto ref = offline(branchDoc(f, faders), f.bundle(), framesOf(p));
        CHECK(matches(p, ref, p.blockCount() - 2, p.blockCount()));
    }
}

TEST_CASE("A CPU budget refusal returns a reason", "[playback][audition][budget]") {
    Fixture f;
    PlaybackOptions options = testOptions();
    options.auditionBudget.maxNodes = 1;
    Live p(f.session, options);
    p.pump(20);
    const command::BranchId b = proposeTrackC(f);
    Auditioner a(p.engine, f.session);

    const playback::AuditionCost cost = p.engine.estimateCost(branchDoc(f, b));
    const auto compiled = playback::compileForPlayback(branchDoc(f, b), f.bundle(), testOptions());
    CHECK(cost.nodes == compiled.graph->nodeCount());

    const std::uint64_t epoch = p.engine.driver().liveEpoch();
    const std::size_t compiles = p.engine.compileCount();
    const std::size_t streams = p.engine.streamCount();
    try {
        a.audition(b);
        FAIL("expected audition_budget_exceeded");
    } catch (const AuditionError& error) {
        CHECK(error.code() == "audition_budget_exceeded");
        const std::string reason = error.what();
        CHECK(reason.find(std::to_string(cost.nodes) + " nodes") != std::string::npos);
        CHECK(reason.find("budget of 1") != std::string::npos);
    }
    p.pump(10);
    CHECK_FALSE(a.heard().has_value());
    CHECK(p.engine.driver().liveEpoch() == epoch);
    CHECK(p.engine.compileCount() == compiles);
    CHECK(p.engine.streamCount() == streams);
}

TEST_CASE("A gesture ended while a proposal is heard commits onto that branch", "[playback][audition]") {
    Fixture f;
    Live p(f.session);
    p.pump(20);
    const command::BranchId b = proposeTrackC(f);
    const std::string branchTip = f.session.history().branchHead(b).envelope.id;
    const std::string mainHead = f.session.history().head().envelope.id;
    Auditioner a(p.engine, f.session);
    a.audition(b);
    p.pump(30);
    const std::size_t compiles = p.engine.compileCount();

    constexpr auto kGain = graph::TrackFaderNode::kGainMilliDb;
    p.engine.beginGesture("trk_a", kGain);
    p.engine.updateGesture("trk_a", kGain, -6'000, 0);
    p.pump(2);
    const command::Revision* revision = p.engine.endGesture("trk_a", kGain, "user", "t");
    REQUIRE(revision != nullptr);
    CHECK(revision->envelope.parents == std::vector<std::string>{branchTip});
    CHECK(revision->branch == std::optional<command::BranchId>{b});
    CHECK(f.session.history().head().envelope.id == mainHead);
    CHECK(f.doc().track("trk_a")->gain.milliDb == 0);
    CHECK(branchDoc(f, b).track("trk_a")->gain.milliDb == -6'000);
    a.onBranchCommitted(b);

    // A main commit while the proposal is heard does not touch the sound.
    f.session.commit({cmd(R"({"op":"track.set_gain","trackId":"trk_b","gainMilliDb":-12000})")}, "user", "t");
    a.onMainCommitted();
    const int from = p.blockCount() + 1;
    p.pump(10);
    CHECK(p.engine.compileCount() == compiles);
    const auto ref = offline(branchDoc(f, b), f.bundle(), framesOf(p));
    CHECK(matches(p, ref, from, p.blockCount()));
    CHECK(p.engine.underruns() == 0);

    // Hearing main again plays main's head, with its own trk_b edit.
    a.hear(Auditioner::Side::main);
    p.pump(30);
    const auto mainRef = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, mainRef, p.lastDuckBlock() + 2, p.blockCount()));
    // Gestures commit onto main again.
    p.engine.beginGesture("trk_a", kGain);
    p.engine.updateGesture("trk_a", kGain, -3'000, 0);
    const command::Revision* onMain = p.engine.endGesture("trk_a", kGain, "user", "t");
    REQUIRE(onMain != nullptr);
    CHECK_FALSE(onMain->branch.has_value());
    CHECK(f.session.history().head().envelope.id == onMain->envelope.id);
}

TEST_CASE("Merging the auditioned proposal makes main the heard document without a second swap of sound",
          "[playback][audition]") {
    Fixture f;
    Live p(f.session);
    p.pump(20);
    const command::BranchId b = proposeTrackC(f);
    Auditioner a(p.engine, f.session);
    a.audition(b);
    p.pump(30);
    const int duck = p.lastDuckBlock();
    const std::uint64_t epoch = p.engine.driver().liveEpoch();
    const std::size_t compiles = p.engine.compileCount();

    // Merging through the auditioner: main is heard as soon as the merge lands.
    const command::Revision& merged = a.merge(b, "user", "t");
    const Document mergedDoc = merged.document;
    CHECK_FALSE(a.heard().has_value());
    CHECK_FALSE(p.engine.gestureBranch().has_value());
    CHECK(f.session.history().head().envelope.id == merged.envelope.id);
    p.pump(20);

    CHECK(p.engine.compileCount() == compiles);
    CHECK(p.engine.driver().liveEpoch() == epoch);
    CHECK(p.lastDuckBlock() == duck);
    const auto ref = offline(mergedDoc, f.bundle(), framesOf(p));
    CHECK(matches(p, ref, duck + 2, p.blockCount()));
    CHECK(p.engine.driver().ownedGraphs() == 1);
    CHECK(p.engine.underruns() == 0);

    // Gestures commit onto main again.
    constexpr auto kGain = graph::TrackFaderNode::kGainMilliDb;
    p.engine.beginGesture("trk_a", kGain);
    p.engine.updateGesture("trk_a", kGain, -3'000, 0);
    const command::Revision* onMain = p.engine.endGesture("trk_a", kGain, "user", "t");
    REQUIRE(onMain != nullptr);
    CHECK_FALSE(onMain->branch.has_value());
    CHECK(auditionCode([&] { (void)a.merge(b, "user", "t"); }) == "audition_not_found");
}

TEST_CASE("Merging a proposal while main is heard makes the sound follow main's new head", "[playback][audition]") {
    Fixture f;
    Live p(f.session);
    p.pump(20);
    const command::BranchId b = proposeTrackC(f);
    Auditioner a(p.engine, f.session);
    REQUIRE_FALSE(a.heard().has_value());
    const std::size_t compiles = p.engine.compileCount();

    const command::Revision& merged = a.merge(b, "user", "t");
    const Document mergedDoc = merged.document;
    CHECK_FALSE(a.heard().has_value());
    CHECK_FALSE(p.engine.gestureBranch().has_value());
    p.pump(30);

    CHECK(p.engine.compileCount() == compiles + 1);
    const int duck = p.lastDuckBlock();
    REQUIRE(duck >= 20);
    const auto ref = offline(mergedDoc, f.bundle(), framesOf(p));
    CHECK(matches(p, ref, duck + 2, p.blockCount()));
    CHECK(p.engine.driver().ownedGraphs() == 1);
    CHECK(p.engine.underruns() == 0);

    // Merging one proposal while another is heard leaves the heard one alone.
    const command::BranchId other = f.session.branch(f.session.history().head().envelope.id);
    f.session.commitOn(other, {cmd(R"({"op":"track.set_gain","trackId":"trk_b","gainMilliDb":-6000})")}, "agent",
                       "t");
    const command::BranchId heardBranch = f.session.branch(f.session.history().head().envelope.id);
    f.session.commitOn(heardBranch, {cmd(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-3000})")},
                       "agent", "t");
    a.audition(heardBranch);
    p.pump(30);
    const std::size_t heardCompiles = p.engine.compileCount();
    const int heardDuck = p.lastDuckBlock();
    (void)a.merge(other, "user", "t");
    p.pump(20);
    CHECK(a.heard() == std::optional<command::BranchId>{heardBranch});
    CHECK(p.engine.compileCount() == heardCompiles);
    CHECK(p.lastDuckBlock() == heardDuck);
}

TEST_CASE("A conflicting merge through the auditioner keeps the proposal heard", "[playback][audition]") {
    Fixture f;
    Live p(f.session);
    p.pump(20);
    const command::BranchId b = f.session.branch(f.session.history().head().envelope.id);
    f.session.commitOn(b, {cmd(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-6000})")}, "agent", "t");
    f.session.commit({cmd(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-3000})")}, "user", "t");
    Auditioner a(p.engine, f.session);
    a.audition(b);
    p.pump(10);

    try {
        (void)a.merge(b, "user", "t");
        FAIL("expected branch_conflict");
    } catch (const command::CommandError& error) {
        CHECK(error.code() == "branch_conflict");
    }
    CHECK(a.heard() == std::optional<command::BranchId>{b});
    CHECK(p.engine.gestureBranch() == std::optional<command::BranchId>{b});
}

TEST_CASE("A gesture ending after the heard proposal was closed on the session commits nothing",
          "[playback][audition]") {
    Fixture f;
    Live p(f.session);
    p.pump(20);
    const command::BranchId b = proposeTrackC(f);
    Auditioner a(p.engine, f.session);
    a.audition(b);
    p.pump(10);
    // Bypassing the auditioner: the session merges the heard branch directly.
    f.session.merge(b, "user", "t");
    const std::size_t revisions = f.session.history().revisions().size();

    constexpr auto kGain = graph::TrackFaderNode::kGainMilliDb;
    p.engine.beginGesture("trk_a", kGain);
    p.engine.updateGesture("trk_a", kGain, -6'000, 0);
    CHECK(auditionCode([&] { (void)p.engine.endGesture("trk_a", kGain, "user", "t"); }) == "audition_not_found");
    CHECK(f.session.history().revisions().size() == revisions);
    // hear(main) recovers.
    a.hear(Auditioner::Side::main);
    CHECK_FALSE(a.heard().has_value());
    p.engine.beginGesture("trk_a", kGain);
    p.engine.updateGesture("trk_a", kGain, -6'000, 0);
    const command::Revision* onMain = p.engine.endGesture("trk_a", kGain, "user", "t");
    REQUIRE(onMain != nullptr);
    CHECK_FALSE(onMain->branch.has_value());
}

TEST_CASE("Discarding the auditioned proposal returns the sound to main", "[playback][audition]") {
    Fixture f;
    Live p(f.session);
    p.pump(20);
    const Document mainDoc = f.doc();
    const command::BranchId b = proposeTrackC(f);
    const std::string branchRev = f.session.history().branchHead(b).envelope.id;
    Auditioner a(p.engine, f.session);
    a.audition(b);
    p.pump(30);
    const int firstDuck = p.lastDuckBlock();

    a.discard(b);
    p.pump(30);

    CHECK_FALSE(a.heard().has_value());
    CHECK(f.session.history().branches().empty());
    CHECK(f.session.history().find(branchRev) != nullptr);
    CHECK_FALSE(f.session.history().reachable(branchRev));
    const int duck = p.lastDuckBlock();
    REQUIRE(duck > firstDuck + 1);
    const auto ref = offline(mainDoc, f.bundle(), framesOf(p));
    CHECK(matches(p, ref, duck + 2, p.blockCount()));
    CHECK(p.engine.streamCount() == 2);
    CHECK(p.engine.driver().ownedGraphs() == 1);
    CHECK(auditionCode([&] { a.audition(b); }) == "audition_not_found");
}

TEST_CASE("An approved plan proposed onto a branch can be auditioned end to end", "[playback][audition][plan]") {
    Fixture f;
    Live p(f.session);
    p.pump(20);
    const Document mainDoc = f.doc();
    const std::string base = f.session.history().head().envelope.id;
    const std::string hash =
        *f.session
             .submitPlan({cmd(addTrack("trk_c")), cmd(place("clp_c", "trk_c", "med_st", 2'000, 3'000, 40'000)),
                          cmd(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-6000})")},
                         {}, base)
             .hashText;
    f.session.approvePlan(hash, "user", "t");
    const command::BranchId b = f.session.proposePlan(hash, "agent", "t");
    CHECK(f.session.history().branchHead(b).envelope.parents == std::vector<std::string>{base});
    Auditioner a(p.engine, f.session);

    a.audition(b);
    p.pump(30);
    const int duck = p.lastDuckBlock();
    REQUIRE(duck >= 20);
    const auto mainRef = offline(mainDoc, f.bundle(), framesOf(p));
    const auto planRef = offline(branchDoc(f, b), f.bundle(), framesOf(p));
    CHECK(matches(p, mainRef, 1, duck));
    CHECK(matches(p, planRef, duck + 2, p.blockCount()));
    CHECK(withinDuckEnvelope(p, mainRef, planRef, duck));

    a.hear(Auditioner::Side::main);
    p.pump(30);
    const auto mainAgain = offline(mainDoc, f.bundle(), framesOf(p));
    CHECK(matches(p, mainAgain, p.lastDuckBlock() + 2, p.blockCount()));
    CHECK(p.engine.driver().ownedGraphs() == 1);
    CHECK(p.engine.streamCount() == 2);
    CHECK(p.engine.underruns() == 0);

    // Merging the proposal lands the plan at the merge revision.
    const std::string mergedId = a.merge(b, "user", "t").envelope.id;
    CHECK(f.session.plans().find(hash)->state == command::PlanState::applied);
    CHECK(f.session.plans().find(hash)->appliedRevision == std::optional<std::string>{mergedId});
}

// m5b-engine-master: a master gesture ended while a proposal is heard commits one
// master.set_gain onto that branch, and main keeps no master.
TEST_CASE("A master gesture ended while a proposal is heard commits one master.set_gain onto that branch",
          "[playback][audition][master]") {
    Fixture f;
    Live p(f.session);
    p.pump(20);
    const command::BranchId b = proposeTrackC(f);
    const std::string branchTip = f.session.history().branchHead(b).envelope.id;
    const std::string mainHead = f.session.history().head().envelope.id;
    Auditioner a(p.engine, f.session);
    a.audition(b);
    p.pump(30);
    const std::size_t compiles = p.engine.compileCount();

    constexpr auto kGain = graph::TrackFaderNode::kGainMilliDb;
    const std::string master = playback::masterSlotKey();
    p.engine.beginGesture(master, kGain);
    p.engine.updateGesture(master, kGain, -6'000, 0);
    p.pump(2);
    const command::Revision* revision = p.engine.endGesture(master, kGain, "user", "t");
    REQUIRE(revision != nullptr);
    REQUIRE(revision->commands.size() == 1);
    CHECK(revision->commands[0].op() == "master.set_gain");
    CHECK(revision->envelope.parents == std::vector<std::string>{branchTip});
    CHECK(revision->branch == std::optional<command::BranchId>{b});
    CHECK(f.session.history().head().envelope.id == mainHead);
    CHECK(f.doc().master() == nullptr);
    REQUIRE(branchDoc(f, b).master() != nullptr);
    CHECK(branchDoc(f, b).master()->gain.milliDb == -6'000);
    a.onBranchCommitted(b);

    const int from = p.blockCount() + 1;
    p.pump(10);
    CHECK(p.engine.compileCount() == compiles);  // a parameter set, no recompile
    const auto ref = offline(branchDoc(f, b), f.bundle(), framesOf(p));
    CHECK(matches(p, ref, from, p.blockCount()));
    CHECK(p.engine.underruns() == 0);
}

// m5c-engine-audition-ticked (spec, "Proposal audition (A/B)", decisions of
// 2026-12-21): a validated plan's ticked steps are heard as a transient
// preview, the ticked steps applied on main's head, without a branch, a
// revision or a change to the plan.
namespace {

const std::string kGainA = R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-6000})";
const std::string kGainB = R"({"op":"track.set_gain","trackId":"trk_b","gainMilliDb":-3000})";

// Adds trk_c with a stereo clip (steps 0 and 1) and turns trk_a down (step 2).
std::string submitThreeSteps(Fixture& f) {
    return *f.session
                .submitPlan({cmd(addTrack("trk_c")), cmd(place("clp_c", "trk_c", "med_st", 2'000, 3'000, 40'000)),
                             cmd(kGainA)},
                            {}, f.session.history().head().envelope.id)
                .hashText;
}

std::optional<std::vector<std::size_t>> noSteps() {
    return std::nullopt;
}

}  // namespace

TEST_CASE("What a plan preview plays equals what applying those steps on main plays, sample for sample",
          "[playback][audition][preview]") {
    struct Case {
        const char* name;
        std::optional<std::vector<std::size_t>> ticked;
    };
    for (const Case& c : {Case{"a subset", std::vector<std::size_t>{0, 2}}, Case{"a subset with a clip", std::vector<std::size_t>{0, 1}},
                          Case{"the whole plan", noSteps()}}) {
        INFO(c.name);
        // The preview: the plan waits, an unrelated main commit lands after its base.
        Fixture f;
        Live p(f.session);
        Auditioner a(p.engine, f.session);
        p.pump(20);
        const std::string hash = submitThreeSteps(f);
        f.exec(kGainB);
        a.onMainCommitted();
        p.pump(10);
        const auto allocations = rt::allocationViolations();
        a.preview(hash, c.ticked);
        p.pump(30);
        CHECK(rt::allocationViolations() == allocations);
        REQUIRE(a.previewed().has_value());
        CHECK(a.previewed()->plan == hash);
        CHECK_FALSE(a.heard().has_value());

        // The same script on a second session where those steps are applied on main.
        Fixture g;
        Live q(g.session);
        Auditioner b(q.engine, g.session);
        q.pump(20);
        const std::string other = submitThreeSteps(g);
        g.exec(kGainB);
        b.onMainCommitted();
        q.pump(10);
        if (c.ticked) {
            const std::string sub =
                *g.session.approvePlanPartial(other, *c.ticked, "user", "t").hashText;
            g.session.applyPlan(sub, "user", "t");
        } else {
            g.session.approvePlan(other, "user", "t");
            g.session.applyPlan(other, "user", "t");
        }
        b.onMainCommitted();
        q.pump(30);

        CHECK(p.out == q.out);
        CHECK(p.lastDuckBlock() == q.lastDuckBlock());
        const auto ref = offline(g.doc(), g.bundle(), framesOf(q));
        CHECK(matches(p, ref, p.lastDuckBlock() + 2, p.blockCount()));
        CHECK(p.engine.underruns() == 0);
    }
}

TEST_CASE("A plan preview and hearing main again leave the history, the journal and the plan as they were",
          "[playback][audition][preview]") {
    Fixture f;
    Live p(f.session);
    Auditioner a(p.engine, f.session);
    p.pump(10);
    const std::string hash = submitThreeSteps(f);
    const command::History& history = f.session.history();
    const std::size_t revisions = history.revisions().size();
    const std::string head = history.head().envelope.id;
    const auto documentHash = history.head().envelope.documentHash;
    const std::string journal = io::readFile(f.bundle() / "journal.ndjson");
    const std::string plan = jcs::canonicalize(f.session.plans().find(hash)->toJson());
    const std::uint64_t generation = f.session.plans().generation();

    a.preview(hash, std::vector<std::size_t>{0, 1});
    p.pump(30);
    CHECK(p.engine.slots().count(playback::trackSlotKey("trk_c")) == 1);  // the preview is heard
    CHECK(f.doc().track("trk_c") == nullptr);                             // main is untouched
    a.hear(Auditioner::Side::main);
    p.pump(30);
    CHECK_FALSE(a.previewed().has_value());
    CHECK(p.engine.slots().count(playback::trackSlotKey("trk_c")) == 0);

    CHECK(history.revisions().size() == revisions);
    CHECK(history.head().envelope.id == head);
    CHECK(history.head().envelope.documentHash == documentHash);
    CHECK(history.branches().empty());
    CHECK(io::readFile(f.bundle() / "journal.ndjson") == journal);
    CHECK(jcs::canonicalize(f.session.plans().find(hash)->toJson()) == plan);
    CHECK(f.session.plans().generation() == generation);
    CHECK(f.session.plans().size() == 1);
    const auto ref = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, ref, p.lastDuckBlock() + 2, p.blockCount()));
    // No revision id was consumed: the next commit takes the id it would have.
    f.exec(kGainB);
    CHECK(history.head().envelope.id == "r" + std::to_string(revisions + 1));
}

TEST_CASE("A main commit while previewing keeps the preview on an unrelated entity and ends it on a written one",
          "[playback][audition][preview]") {
    Fixture f;
    Live p(f.session);
    Auditioner a(p.engine, f.session);
    p.pump(10);
    const std::string hash = submitThreeSteps(f);
    a.preview(hash, std::vector<std::size_t>{0, 2});
    p.pump(30);

    // trk_b is outside the plan: the preview stays and the sound follows the new head.
    f.exec(kGainB);
    a.onMainCommitted();
    REQUIRE(a.previewed().has_value());
    CHECK(a.previewed()->steps == std::vector<std::size_t>{0, 2});
    int from = p.blockCount() + 1;
    p.pump(10);
    const auto previewRef = offline(f.session.previewPlan(hash, {0, 2}), f.bundle(), framesOf(p));
    CHECK(f.session.previewPlan(hash, {0, 2}).track("trk_b")->gain.milliDb == -3'000);
    CHECK(matches(p, previewRef, from, p.blockCount()));

    // trk_a is in the write set: the plan is stale, the preview ends and main is heard.
    f.exec(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-1000})");
    a.onMainCommitted();
    CHECK_FALSE(a.previewed().has_value());
    CHECK_FALSE(a.heard().has_value());
    p.pump(30);
    const auto mainRef = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, mainRef, p.lastDuckBlock() + 2, p.blockCount()));
    CHECK(p.engine.slots().count(playback::trackSlotKey("trk_c")) == 0);
}

TEST_CASE("A plan preview over the budget is refused and changes nothing", "[playback][audition][preview][budget]") {
    Fixture f;
    PlaybackOptions options = testOptions();
    options.auditionBudget.maxBytes = 1'000;
    Live p(f.session, options);
    Auditioner a(p.engine, f.session);
    p.pump(20);
    const std::string hash = submitThreeSteps(f);
    const std::uint64_t epoch = p.engine.driver().liveEpoch();
    const std::size_t compiles = p.engine.compileCount();
    const std::size_t streams = p.engine.streamCount();

    CHECK(auditionCode([&] { a.preview(hash, std::vector<std::size_t>{0, 1}); }) == "audition_budget_exceeded");
    p.pump(10);
    CHECK_FALSE(a.previewed().has_value());
    CHECK_FALSE(a.heard().has_value());
    CHECK(p.engine.driver().liveEpoch() == epoch);
    CHECK(p.engine.compileCount() == compiles);
    CHECK(p.engine.streamCount() == streams);
    // Step 2 alone adds no stream: it is under the budget.
    a.preview(hash, std::vector<std::size_t>{2});
    CHECK(a.previewed().has_value());
}

TEST_CASE("A gesture ended while a preview is heard commits onto main and the preview follows it",
          "[playback][audition][preview]") {
    Fixture f;
    Live p(f.session);
    Auditioner a(p.engine, f.session);
    p.pump(10);
    const std::string hash = submitThreeSteps(f);
    a.preview(hash, std::vector<std::size_t>{0, 2});
    p.pump(30);
    const std::size_t revisions = f.session.history().revisions().size();

    constexpr auto kGain = graph::TrackFaderNode::kGainMilliDb;
    p.engine.beginGesture("trk_b", kGain);
    p.engine.updateGesture("trk_b", kGain, -9'000, 0);
    p.pump(2);
    const command::Revision* revision = p.engine.endGesture("trk_b", kGain, "user", "t");
    REQUIRE(revision != nullptr);
    CHECK_FALSE(revision->branch.has_value());
    CHECK(f.session.history().head().envelope.id == revision->envelope.id);
    CHECK(f.session.history().revisions().size() == revisions + 1);
    CHECK(f.doc().track("trk_b")->gain.milliDb == -9'000);
    a.onMainCommitted();
    REQUIRE(a.previewed().has_value());
    const int from = p.blockCount() + 1;
    p.pump(10);
    const auto ref = offline(f.session.previewPlan(hash, {0, 2}), f.bundle(), framesOf(p));
    CHECK(matches(p, ref, from, p.blockCount()));
}

TEST_CASE("A plan preview ends when the plan leaves validated, and hearing a branch replaces it",
          "[playback][audition][preview]") {
    Fixture f;
    Live p(f.session);
    Auditioner a(p.engine, f.session);
    const std::string hash = submitThreeSteps(f);
    a.preview(hash, noSteps());
    REQUIRE(a.previewed().has_value());
    CHECK(a.previewed()->steps == std::vector<std::size_t>{0, 1, 2});
    a.onPlansChanged();  // nothing moved: the preview stays
    CHECK(a.previewed().has_value());

    f.session.approvePlan(hash, "user", "t");
    a.onPlansChanged();
    CHECK_FALSE(a.previewed().has_value());
    CHECK_FALSE(a.heard().has_value());

    const std::string again = *f.session
                                   .submitPlan({cmd(kGainB)}, {}, f.session.history().head().envelope.id)
                                   .hashText;
    a.preview(again, std::vector<std::size_t>{0});
    const command::BranchId b = proposeTrackC(f);
    a.audition(b);
    CHECK_FALSE(a.previewed().has_value());
    CHECK(a.heard() == std::optional<command::BranchId>{b});
    a.preview(again, noSteps());  // a preview replaces the branch heard
    CHECK_FALSE(a.heard().has_value());
    CHECK(a.previewed().has_value());
}

TEST_CASE("A gesture cancelled or refused while a preview is heard returns the sound to the preview's value",
          "[playback][audition][preview]") {
    Fixture f;
    Live p(f.session);
    Auditioner a(p.engine, f.session);
    p.pump(10);
    const std::string hash = submitThreeSteps(f);
    a.preview(hash, std::vector<std::size_t>{0, 1, 2});
    p.pump(30);
    const std::size_t revisions = f.session.history().revisions().size();
    constexpr auto kGain = graph::TrackFaderNode::kGainMilliDb;

    // trk_a is written by the plan: the preview holds -6 dB, main 0 dB.
    REQUIRE(f.session.previewPlan(hash, {0, 1, 2}).track("trk_a")->gain.milliDb == -6'000);
    p.engine.beginGesture("trk_a", kGain);
    p.engine.updateGesture("trk_a", kGain, -20'000, 0);
    p.pump(4);
    p.engine.cancelGesture("trk_a", kGain);
    int from = p.blockCount() + 1;
    p.pump(10);
    const auto ref = offline(f.session.previewPlan(hash, {0, 1, 2}), f.bundle(), framesOf(p));
    CHECK(matches(p, ref, from, p.blockCount()));

    // trk_c exists in the preview only: the commit on main is refused and the
    // sound returns to the preview's value.
    p.engine.beginGesture("trk_c", kGain);
    p.engine.updateGesture("trk_c", kGain, -20'000, 0);
    p.pump(4);
    CHECK_THROWS(p.engine.endGesture("trk_c", kGain, "user", "t"));
    from = p.blockCount() + 1;
    p.pump(10);
    const auto again = offline(f.session.previewPlan(hash, {0, 1, 2}), f.bundle(), framesOf(p));
    CHECK(matches(p, again, from, p.blockCount()));
    CHECK(f.session.history().revisions().size() == revisions);
    REQUIRE(a.previewed().has_value());
}

// ---- Take audition (architecture spec, "Proposal audition (A/B)", decided
// 2026-12-27): one take of a track heard in place of the chosen one, on main's
// head, with the ordinary duck-and-swap and nothing committed.

namespace {

std::string placeOnLane(const std::string& clipId, const std::string& mediaId, std::int64_t at, std::int64_t from,
                        std::int64_t length, int lane) {
    return R"({"op":"clip.place","clipId":")" + clipId + R"(","trackId":"trk_a","mediaId":")" + mediaId +
           R"(","position":{"domain":"audio","value":")" + std::to_string(at) + R"("},"sourceStart":")" +
           std::to_string(from) + R"(","length":")" + std::to_string(length) + R"(","lane":)" + std::to_string(lane) +
           "}";
}

std::string muteClip(const std::string& clipId, bool muted) {
    return R"({"op":"clip.set_mute","clipId":")" + clipId + R"(","muted":)" + (muted ? "true" : "false") + "}";
}

// trk_a gets two more takes over clp_a (lane 0, heard): clp_t2 on lane 1 and
// clp_t3 on lane 2, both muted, each from another part of the media.
void addTakes(Fixture& f) {
    f.session.commit({cmd(placeOnLane("clp_t2", "med_st", 0, 5'000, 50'000, 1)), cmd(muteClip("clp_t2", true)),
                      cmd(placeOnLane("clp_t3", "med_st", 0, 9'000, 50'000, 2)), cmd(muteClip("clp_t3", true))},
                     "test", "t");
}

// The document choosing the take would commit, built by hand: the take
// unmuted, the heard one muted.
Document chosen(const Fixture& f, const std::string& take, const std::string& heard) {
    return command::prepareTransaction(f.doc(), {cmd(muteClip(take, false)), cmd(muteClip(heard, true))}).result;
}

std::string commandCode(const std::function<void()>& action) {
    try {
        action();
    } catch (const command::CommandError& error) {
        return error.code();
    }
    return "no error";
}

}  // namespace

TEST_CASE("Hearing a take plays the track with that take in place of the chosen one, by duck-and-swap",
          "[playback][audition][take]") {
    Fixture f;
    addTakes(f);
    Live p(f.session);
    Auditioner a(p.engine, f.session);
    p.pump(40);
    const Document mainDoc = f.doc();
    const std::uint64_t epoch = p.engine.driver().liveEpoch();
    const std::size_t streams = p.engine.streamCount();
    CHECK_FALSE(a.taken().has_value());

    const auto allocations = rt::allocationViolations();
    a.take("trk_a", 1);
    p.pump(30);

    REQUIRE(a.taken().has_value());
    CHECK(a.taken()->trackId == "trk_a");
    CHECK(a.taken()->lane == 1);
    CHECK_FALSE(a.heard().has_value());
    CHECK_FALSE(a.previewed().has_value());
    CHECK(p.engine.driver().liveEpoch() != epoch);
    CHECK(f.doc().documentHash() == mainDoc.documentHash());  // main is untouched
    CHECK(f.doc().clip("clp_t2")->muted);
    const int duck = p.lastDuckBlock();
    REQUIRE(duck >= 40);
    const Document takeDoc = chosen(f, "clp_t2", "clp_a");
    const auto mainRef = offline(mainDoc, f.bundle(), framesOf(p));
    const auto takeRef = offline(takeDoc, f.bundle(), framesOf(p));
    REQUIRE(mainRef != takeRef);  // the takes sound different
    CHECK(matches(p, mainRef, 1, duck));
    CHECK(matches(p, takeRef, duck + 2, p.blockCount()));
    CHECK(withinDuckEnvelope(p, mainRef, takeRef, duck));
    // Only the live graph exists, on the streams the track had.
    CHECK(p.engine.driver().ownedGraphs() == 1);
    CHECK(p.engine.streamCount() == streams);
    CHECK(p.engine.underruns() == 0);
    CHECK(rt::allocationViolations() == allocations);

    // Hearing main again is another duck-and-swap back to the chosen take.
    a.hear(Auditioner::Side::main);
    p.pump(30);
    CHECK_FALSE(a.taken().has_value());
    const int back = p.lastDuckBlock();
    REQUIRE(back > duck + 1);
    const auto mainAgain = offline(mainDoc, f.bundle(), framesOf(p));
    const auto takeAgain = offline(takeDoc, f.bundle(), framesOf(p));
    CHECK(matches(p, takeAgain, duck + 2, back));
    CHECK(matches(p, mainAgain, back + 2, p.blockCount()));
    CHECK(p.engine.underruns() == 0);
    CHECK(rt::allocationViolations() == allocations);
}

TEST_CASE("Hearing a take and main again leaves the history, the journal and the plan store as they were",
          "[playback][audition][take]") {
    Fixture f;
    addTakes(f);
    Live p(f.session);
    Auditioner a(p.engine, f.session);
    p.pump(10);
    const command::History& history = f.session.history();
    const std::size_t revisions = history.revisions().size();
    const std::string head = history.head().envelope.id;
    const auto documentHash = history.head().envelope.documentHash;
    const std::string journal = io::readFile(f.bundle() / "journal.ndjson");
    const std::uint64_t generation = f.session.plans().generation();

    a.take("trk_a", 2);
    p.pump(30);
    a.take("trk_a", 1);
    p.pump(30);
    a.hear(Auditioner::Side::main);
    p.pump(30);

    CHECK(history.revisions().size() == revisions);
    CHECK(history.head().envelope.id == head);
    CHECK(history.head().envelope.documentHash == documentHash);
    CHECK(history.branches().empty());
    CHECK(io::readFile(f.bundle() / "journal.ndjson") == journal);
    CHECK(f.session.plans().generation() == generation);
    CHECK(f.session.plans().size() == 0);
    // No revision id was consumed: the next commit takes the id it would have.
    f.exec(kGainB);
    CHECK(history.head().envelope.id == "r" + std::to_string(revisions + 1));
}

TEST_CASE("One side is heard: a take replaces a branch, a preview and another take, and they replace it",
          "[playback][audition][take]") {
    Fixture f;
    addTakes(f);
    Live p(f.session);
    Auditioner a(p.engine, f.session);
    p.pump(10);
    const std::string hash = submitThreeSteps(f);
    const command::BranchId b = proposeTrackC(f);

    a.audition(b);
    a.take("trk_a", 1);
    CHECK_FALSE(a.heard().has_value());
    CHECK(a.taken() == std::optional<playback::AuditionTake>{playback::AuditionTake{"trk_a", 1}});
    CHECK_FALSE(p.engine.gestureBranch().has_value());  // gestures commit onto main again

    a.take("trk_a", 2);  // another take
    CHECK(a.taken() == std::optional<playback::AuditionTake>{playback::AuditionTake{"trk_a", 2}});
    p.pump(30);
    const auto third = offline(chosen(f, "clp_t3", "clp_a"), f.bundle(), framesOf(p));
    CHECK(matches(p, third, p.lastDuckBlock() + 2, p.blockCount()));

    a.preview(hash, std::vector<std::size_t>{0, 2});
    CHECK_FALSE(a.taken().has_value());
    REQUIRE(a.previewed().has_value());
    a.take("trk_a", 1);
    CHECK_FALSE(a.previewed().has_value());
    CHECK(a.taken().has_value());

    a.audition(b);
    CHECK_FALSE(a.taken().has_value());
    CHECK(a.heard() == std::optional<command::BranchId>{b});

    // The take already chosen is heard too: the side is the take, the sound main's.
    a.take("trk_a", 0);
    CHECK(a.taken() == std::optional<playback::AuditionTake>{playback::AuditionTake{"trk_a", 0}});
    p.pump(30);
    const auto mainRef = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, mainRef, p.lastDuckBlock() + 2, p.blockCount()));
}

TEST_CASE("A main commit ends a take audition and a branch commit does not", "[playback][audition][take]") {
    Fixture f;
    addTakes(f);
    Live p(f.session);
    Auditioner a(p.engine, f.session);
    p.pump(10);
    const command::BranchId b = proposeTrackC(f);
    a.take("trk_a", 1);
    p.pump(30);

    f.session.commitOn(b, {cmd(R"({"op":"track.set_gain","trackId":"trk_c","gainMilliDb":-2000})")}, "agent", "t");
    a.onBranchCommitted(b);
    CHECK(a.taken().has_value());

    // Any commit on main, an unrelated one too: main's new head is heard.
    f.exec(kGainB);
    a.onMainCommitted();
    CHECK_FALSE(a.taken().has_value());
    CHECK_FALSE(a.heard().has_value());
    p.pump(30);
    const auto mainRef = offline(f.doc(), f.bundle(), framesOf(p));
    CHECK(matches(p, mainRef, p.lastDuckBlock() + 2, p.blockCount()));

    // Merging a proposal is a main commit as well.
    a.take("trk_a", 1);
    a.merge(b, "user", "t");
    CHECK_FALSE(a.taken().has_value());
    p.pump(30);
    CHECK(p.engine.slots().count(playback::trackSlotKey("trk_c")) == 1);
}

TEST_CASE("A take audition that is refused changes nothing", "[playback][audition][take][budget]") {
    Fixture f;
    addTakes(f);
    PlaybackOptions options = testOptions();
    options.auditionBudget.maxNodes = 1;
    Live p(f.session, options);
    Auditioner a(p.engine, f.session);
    p.pump(20);
    const std::uint64_t epoch = p.engine.driver().liveEpoch();
    const std::size_t compiles = p.engine.compileCount();

    CHECK(commandCode([&] { a.take("trk_none", 0); }) == "not_found");
    CHECK(commandCode([&] { a.take("trk_a", 9); }) == "not_found");
    CHECK(commandCode([&] { a.take("trk_b", 0); }) == "not_found");  // a clip, no take
    try {
        a.take("trk_a", 1);
        FAIL("the take is over the budget");
    } catch (const AuditionError& error) {
        CHECK(error.code() == "audition_budget_exceeded");
        REQUIRE(error.detail().has_value());
        CHECK(error.detail()->resource == "cpu");
        CHECK(error.detail()->budget == 1);
    }
    p.pump(10);
    CHECK_FALSE(a.taken().has_value());
    CHECK_FALSE(a.heard().has_value());
    CHECK(p.engine.driver().liveEpoch() == epoch);
    CHECK(p.engine.compileCount() == compiles);
}
